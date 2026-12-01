import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Prisma, RoleEnum } from '@prisma/client';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../../auth/token.util';
import type { PrismaService } from '../../prisma/prisma.service';
import type { BranchActivityResponse } from '@shipde/contracts';

const shop = randomUUID();
const other = randomUUID();
const platformEvent = randomUUID();
let app: NestExpressApplication;
let db: PrismaService;
let owner: Awaited<ReturnType<typeof session>>;

async function session(role: RoleEnum, scopes: string[] = ['*'], permissions?: string[]) {
  const customRole =
    permissions &&
    (await db.role.create({
      data: {
        merchant_id: shop,
        name: randomUUID(),
        permissions: { create: permissions.map((code) => ({ permission: { connect: { code } } })) },
      },
    }));
  const user = await db.user.create({
    data: {
      merchant_id: shop,
      full_name: 'Activity fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: scopes,
      custom_role_id: customRole?.id,
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: shop, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  const { SessionService } = await import('../../session/session.service.js');
  await app
    .get(SessionService)
    .create({ sessionId: sid, userId: user.id, merchantId: shop, token });
  return { token, id: user.id };
}

before(async () => {
  const ciDatabaseUrl =
    process.env.CI === 'true' || process.env.CI === '1'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined;
  const url =
    process.env.DATABASE_URL?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() || ciDatabaseUrl;
  if (!url) throw new Error('[FAIL_CLOSED] Activity Supertests require an injected DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../../app.module.js');
  const { PrismaService } = await import('../../prisma/prisma.service.js');
  const { RbacService } = await import('../../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Activity shop' })),
  });
  await db.branch.create({
    data: { merchant_id: shop, code: 'DEFAULT', name: 'Default branch', is_default: true },
  });
  owner = await session('OWNER');
});

after(async () => {
  try {
    if (db) {
      await db.auditLog.deleteMany({ where: { id: platformEvent, merchant_id: null } });
      await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
    }
  } finally {
    await app?.close();
  }
});

function branch(merchant_id = shop) {
  return db.branch.create({ data: { merchant_id, code: randomUUID(), name: 'Activity branch' } });
}

function branchEvents(entity_id: string) {
  return { entity_type: 'branch', merchant_id: shop, entity_id };
}

function event(entity_id: string, overrides: Partial<Prisma.AuditLogUncheckedCreateInput> = {}) {
  return db.auditLog.create({
    data: {
      ...branchEvents(entity_id),
      action: 'BRANCH_UPDATED',
      reason: 'correlation_id:activity-shared',
      ...overrides,
    },
  });
}

function get(id: string, token: string | null = owner.token, correlation = randomUUID() as string) {
  const req = request(app.getHttpServer())
    .get(`/api/v1/branches/${id}/activity`)
    .set('x-correlation-id', correlation);
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
}

function denied(body: Record<string, unknown> & { error: { code: string } }, code: string) {
  assert.equal(body.error.code, code);
  assert.equal(body.data, undefined);
  assert.doesNotMatch(JSON.stringify(body), /"items"|"next_cursor"/);
}

test('AC-COM-07-01 deactivation commits the history returned by the guarded read', async () => {
  const { id } = await branch();
  const origin = randomUUID();
  const read = randomUUID();
  await request(app.getHttpServer())
    .post(`/api/v1/branches/${id.toUpperCase()}/deactivate`)
    .set('Authorization', `Bearer ${owner.token}`)
    .set('x-correlation-id', origin)
    .expect(200);
  const stored = await db.auditLog.findFirstOrThrow({
    where: { merchant_id: shop, action: 'BRANCH_DEACTIVATED', reason: `correlation_id:${origin}` },
  });
  const response = await get(id, owner.token, read).expect(200);
  const { data, meta }: BranchActivityResponse = response.body;
  assert.equal(meta.correlation_id, read);
  assert.equal(data.next_cursor, null);
  assert.equal(data.items.length, 1);
  const [item] = data.items;
  assert.match(item.occurred_at, /Z$/);
  assert.equal(Date.parse(item.occurred_at), stored.created_at.getTime());
  assert.deepEqual(item, {
    id: stored.id,
    occurred_at: item.occurred_at,
    actor_id: owner.id,
    action: 'BRANCH_DEACTIVATED',
    correlation_id: origin,
    before: { status: 'ACTIVE' },
    after: { status: 'INACTIVE' },
    change: 'recorded',
    protected_changes: false,
  });
});

test('AC-COM-07-02 requires an active session', async () => {
  const { id } = await branch();
  for (const [token, code] of [
    [null, 'UNAUTHENTICATED'],
    ['invalid', 'SESSION_INVALID'],
  ] as const) {
    denied((await get(id, token).expect(401)).body, code);
  }
});

test('AC-COM-07-03 rechecks both grants, branch scope and support authority on every page', async () => {
  const { id, code } = await branch();
  await event(id);
  await event(id);
  const grants = ['iam:shop_view', 'audit:view'];
  for (const user of [
    await session('OPS_CSKH'),
    await session('ACCOUNTANT'),
    await session('PLATFORM_ADMIN', ['*'], grants),
  ]) {
    denied((await get(id, user.token).expect(403)).body, 'FORBIDDEN');
  }
  const reader = await session('OPS_CSKH', [code], grants);
  const first = await get(id, reader.token).query({ limit: 1 }).expect(200);
  const cursor = first.body.data.next_cursor;
  assert.ok(cursor);
  const where = { id: reader.id, merchant_id: shop };
  await db.user.update({ where, data: { store_scopes: [] } });
  denied((await get(id, reader.token).query({ cursor }).expect(403)).body, 'FORBIDDEN');
  await db.user.update({ where, data: { store_scopes: [id], custom_role_id: null } });
  denied((await get(id, reader.token).query({ cursor }).expect(403)).body, 'FORBIDDEN');
});

test('AC-COM-07-04 isolates the collection and audits indistinguishable missing/foreign probes', async () => {
  const local = await branch();
  const foreign = await branch(other);
  const allowed = await event(local.id);
  for (const overrides of [
    { merchant_id: other },
    { merchant_id: null, id: platformEvent },
    { entity_type: 'user' },
    { action: 'BRANCH_DELETED' },
  ])
    await event(local.id, overrides);
  const probe = randomUUID();
  const foreignRead = await get(foreign.id, owner.token, probe)
    .query({ merchant_id: other })
    .expect(404);
  const missing = await get(randomUUID(), owner.token, probe).expect(404);
  denied(foreignRead.body, 'BRANCH_NOT_FOUND');
  assert.deepEqual(foreignRead.body, missing.body);
  const audits = await db.auditLog.findMany({
    where: {
      merchant_id: shop,
      user_id: owner.id,
      action: 'BRANCH_ACTIVITY_READ_DENIED',
      reason: `correlation_id:${probe}`,
    },
  });
  assert.equal(audits.length, 2);
  for (const audit of audits) {
    assert.equal(audit.entity_type, 'security');
    assert.equal(audit.ip_address, null);
    assert.equal(audit.old_value, null);
    assert.equal(audit.new_value, null);
    assert.doesNotMatch(JSON.stringify(audit), new RegExp(`${foreign.id}|${other}`));
  }
  const result = await get(local.id).query({ merchant_id: other }).expect(200);
  assert.deepEqual(
    result.body.data.items.map((i: { id: string }) => i.id),
    [allowed.id]
  );
});

test('AC-COM-07-07 repeat reads leave an empty branch and its history untouched', async () => {
  const original = await branch();
  for (let i = 0; i < 2; i++) {
    assert.deepEqual((await get(original.id).expect(200)).body.data, {
      items: [],
      next_cursor: null,
    });
  }
  assert.deepEqual(
    await db.branch.findFirst({ where: { id: original.id, merchant_id: shop } }),
    original
  );
  assert.equal(await db.auditLog.count({ where: branchEvents(original.id) }), 0);
});

test('AC-COM-07-08 visits tied events once while newer events arrive', async () => {
  const { id } = await branch();
  const created_at = new Date('2026-10-01T00:00:00.000Z');
  const original = await Promise.all(Array.from({ length: 3 }, () => event(id, { created_at })));
  const expected = original
    .map((row) => row.id)
    .sort()
    .reverse();
  const seen: string[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < expected.length; i++) {
    const query = cursor ? { limit: 1, cursor } : { limit: 1 };
    const { body } = await get(id).query(query).expect(200);
    const page: BranchActivityResponse['data'] = body.data;
    assert.equal(page.items.length, 1);
    seen.push(page.items[0].id);
    cursor = page.next_cursor;
    assert.equal(Boolean(cursor), i + 1 < expected.length);
    if (i === 0) await event(id, { created_at: new Date(created_at.getTime() + 1000) });
  }
  assert.deepEqual(seen, expected);
  const fresh = (await get(id).expect(200)).body.data.items;
  assert.equal(fresh.length, 4);
  assert.ok(!seen.includes(fresh[0].id));
});

test('AC-COM-07-09 rejects invalid pagination and accepts a corrected request', async () => {
  const a = await branch();
  const b = await branch();
  await event(a.id);
  await event(a.id);
  const cursor = (await get(a.id).query({ limit: 1 }).expect(200)).body.data.next_cursor;
  assert.ok(cursor);
  for (const query of [
    { cursor },
    { cursor: 'PRIVATE_FIXTURE' },
    { limit: 0 },
    { limit: 101 },
    { limit: '1.5' },
  ]) {
    const correlation = randomUUID();
    const bad = await get(b.id, owner.token, correlation).query(query).expect(400);
    denied(bad.body, 'VALIDATION_ERROR');
    assert.equal(bad.headers['x-correlation-id'], correlation);
    assert.equal(bad.body.meta.correlation_id, correlation);
    assert.doesNotMatch(JSON.stringify(bad.body), /PRIVATE_FIXTURE|activity-shared/);
  }
  assert.deepEqual((await get(b.id).query({ limit: 1 }).expect(200)).body.data, {
    items: [],
    next_cursor: null,
  });
});

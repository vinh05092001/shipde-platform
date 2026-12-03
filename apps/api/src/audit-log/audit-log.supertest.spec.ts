import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Prisma, RoleEnum } from '@prisma/client';
import type { AuditLogListResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const platformEvent = randomUUID();
/** A per-run resource type keeps this suite's rows apart from any other writer's. */
const kind = `Fx${randomBytes(8).toString('hex')}`;
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: { token: string; id: string };

/** Fails closed unless the URL names a PostgreSQL host and database. */
function databaseUrl(): string {
  const ci =
    process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined;
  const raw = process.env.DATABASE_URL?.trim() || ci;
  let url: URL | undefined;
  try {
    url = raw ? new URL(raw) : undefined;
  } catch {
    url = undefined;
  }
  const db = url?.pathname.replace(/^\//, '');
  if (!raw || !url || !/^postgres(?:ql)?:$/.test(url.protocol) || !url.hostname || !db)
    throw new Error('[FAIL_CLOSED] Audit log Supertests require a PostgreSQL DATABASE_URL.');
  return raw;
}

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
      full_name: 'Audit fixture',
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
  const { SessionService } = await import('../session/session.service.js');
  await app
    .get(SessionService)
    .create({ sessionId: sid, userId: user.id, merchantId: shop, token });
  return { token, id: user.id };
}

before(async () => {
  process.env.DATABASE_URL = databaseUrl();
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { applyBodyParsers } = await import('../body-parsers.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Production order (main.ts): route-scoped body readers before the global JSON parser.
  applyBodyParsers(app, 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Audit shop' })),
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
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

function event(data: Partial<Prisma.AuditLogUncheckedCreateInput> = {}) {
  return db.auditLog.create({
    data: {
      merchant_id: shop,
      entity_type: kind,
      entity_id: randomUUID(),
      action: 'FX_DONE',
      ...data,
    },
  });
}

function list(
  query: Record<string, string>,
  token: string | null = owner.token,
  id = randomUUID()
) {
  const req = request(app.getHttpServer())
    .get('/api/v1/audit-logs')
    .query(query)
    .set('x-correlation-id', id);
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
}

function denied(body: { error: { code: string }; data?: unknown }, code: string) {
  assert.equal(body.error.code, code);
  assert.equal(body.data, undefined);
  assert.doesNotMatch(JSON.stringify(body), /"items"|"next_cursor"/);
}

test('AC-ADM-03-01 a committed branch deactivation appears with its actor, uncached', async () => {
  const branch = await db.branch.create({
    data: { merchant_id: shop, code: randomUUID(), name: 'Audit branch' },
  });
  await request(app.getHttpServer())
    .post(`/api/v1/branches/${branch.id}/deactivate`)
    .set('Authorization', `Bearer ${owner.token}`)
    .expect(200);
  const read = randomUUID();
  const res = await list({ entity_type: 'branch', action: 'BRANCH_DEACTIVATED' }, owner.token, read)
    .set('If-None-Match', '*')
    .expect(200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const { data, meta }: AuditLogListResponse = res.body;
  assert.equal(meta.correlation_id, read);
  assert.equal(data.next_cursor, null);
  assert.deepEqual(
    data.items.map(({ action, entity_type, entity_id, actor_user_id }) => ({
      action,
      entity_type,
      entity_id,
      actor_user_id,
    })),
    [
      {
        action: 'BRANCH_DEACTIVATED',
        entity_type: 'branch',
        entity_id: branch.id,
        actor_user_id: owner.id,
      },
    ]
  );
  assert.match(data.items[0].occurred_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/);
});

test('AC-ADM-03-02 requires a live session', async () => {
  denied((await list({}, null).expect(401)).body, 'UNAUTHENTICATED');
  const invalid = await list({}, 'invalid').expect(401);
  denied(invalid.body, 'SESSION_INVALID');
  assert.equal(invalid.body.error.next_action, 'LOGIN');
});

test('AC-ADM-03-03 denies readers without audit:view or the shop-wide scope', async () => {
  await event();
  for (const reader of [
    await session('OPS_CSKH'),
    await session('ACCOUNTANT', ['DEFAULT']),
    await session('PLATFORM_ADMIN', ['*'], ['audit:view']),
  ]) {
    denied((await list({ entity_type: kind }, reader.token).expect(403)).body, 'FORBIDDEN');
  }
  const finance = await session('ACCOUNTANT', ['*']);
  const ok = await list({ entity_type: kind }, finance.token).expect(200);
  assert.ok(ok.body.data.items.length >= 1);
});

test('AC-ADM-03-04 lists only the session shop, whatever merchant hint is sent', async () => {
  const mine = await event({ entity_id: randomUUID() });
  const foreign = await event({ merchant_id: other, entity_id: mine.entity_id });
  await event({ id: platformEvent, merchant_id: null, entity_id: mine.entity_id });
  const res = await list({ entity_type: kind, limit: '100' }).expect(200);
  const ids = res.body.data.items.map((item: { id: string }) => item.id);
  assert.ok(ids.includes(mine.id));
  assert.ok(!ids.includes(foreign.id) && !ids.includes(platformEvent));
  const hint = await list({ entity_type: kind, merchant_id: other }).expect(400);
  denied(hint.body, 'VALIDATION_ERROR');
});

test('AC-ADM-03-09 pages tied timestamps once each and rejects a foreign cursor', async () => {
  const tied = `${kind}T`;
  const at = new Date('2026-12-01T00:00:00.000Z');
  const rows = await Promise.all([0, 1, 2].map(() => event({ entity_type: tied, created_at: at })));
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const query: Record<string, string> = { entity_type: tied, limit: '1' };
    if (cursor) query.cursor = cursor;
    const page: AuditLogListResponse = (await list(query).expect(200)).body;
    seen.push(...page.data.items.map((item) => item.id));
    cursor = page.data.next_cursor;
  } while (cursor);
  assert.deepEqual(
    seen,
    rows
      .map((row) => row.id)
      .sort()
      .reverse()
  );
  const first: AuditLogListResponse = (await list({ entity_type: tied, limit: '1' }).expect(200))
    .body;
  const next = first.data.next_cursor ?? '';
  denied((await list({ entity_type: kind, cursor: next }).expect(400)).body, 'VALIDATION_ERROR');
  const body = await list({})
    .set('Content-Type', 'application/json')
    .send('{"broken":')
    .expect(200);
  assert.equal(body.body.success, true);
});

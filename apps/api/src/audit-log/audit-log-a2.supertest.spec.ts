import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Prisma } from '@prisma/client';
import type { AuditLogItem, AuditLogListResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
/** A per-run resource type keeps this suite's range rows apart from any other writer's. */
const kind = `Fx${randomBytes(8).toString('hex')}`;
const marker = '0909123456 PRIVATE';
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let token: string;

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
  const name = url?.pathname.replace(/^\//, '');
  if (!raw || !url || !/^postgres(?:ql)?:$/.test(url.protocol) || !url.hostname || !name)
    throw new Error('[FAIL_CLOSED] Audit log Supertests require a PostgreSQL DATABASE_URL.');
  return raw;
}

before(async () => {
  process.env.DATABASE_URL = databaseUrl();
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { SessionService } = await import('../session/session.service.js');
  const { applyBodyParsers } = await import('../body-parsers.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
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
  const user = await db.user.create({
    data: {
      merchant_id: shop,
      full_name: 'Audit fixture',
      password_hash: 'fixture',
      role: 'OWNER',
      status: 'active',
      store_scopes: ['*'],
    },
  });
  const sid = randomUUID();
  ({ token } = signAccessToken(
    { sub: user.id, sid, mid: shop, role: 'OWNER', st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  ));
  await app
    .get(SessionService)
    .create({ sessionId: sid, userId: user.id, merchantId: shop, token });
});

after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

function event(data: Partial<Prisma.AuditLogUncheckedCreateInput> = {}) {
  return db.auditLog.create({
    data: { merchant_id: shop, entity_type: kind, entity_id: randomUUID(), action: 'FX', ...data },
  });
}

function list(query: Record<string, string>) {
  return request(app.getHttpServer())
    .get('/api/v1/audit-logs')
    .query(query)
    .set('Authorization', `Bearer ${token}`);
}

test('AC-ADM-03-14 a committed branch change lists its masked before and after state', async () => {
  const branch = await db.branch.create({
    data: { merchant_id: shop, code: randomUUID(), name: 'Audit branch', phone: '0909123456' },
  });
  await request(app.getHttpServer())
    .post(`/api/v1/branches/${branch.id}/deactivate`)
    .set('Authorization', `Bearer ${token}`)
    .expect(200);
  const seeded = await event({
    entity_type: 'branch',
    action: 'BRANCH_UPDATED',
    old_value: { name: marker, is_default: false },
    new_value: { phone: marker, is_default: true },
  });
  const res = await list({ entity_type: 'branch' }).expect(200);
  const items: AuditLogItem[] = (res.body as AuditLogListResponse).data.items;
  const change = ({ before, after, protected_changes }: AuditLogItem) => ({
    before,
    after,
    protected_changes,
  });
  const deactivated = items.find((item) => item.entity_id === branch.id);
  assert.ok(deactivated);
  assert.deepEqual(change(deactivated), {
    before: { status: 'ACTIVE' },
    after: { status: 'INACTIVE' },
    protected_changes: false,
  });
  const masked = items.find((item) => item.id === seeded.id);
  assert.ok(masked);
  assert.deepEqual(change(masked), {
    before: { is_default: false },
    after: { is_default: true },
    protected_changes: true,
  });
  assert.doesNotMatch(JSON.stringify(res.body), /0909|PRIVATE|Audit branch/);
});

test('AC-ADM-03-15 a date range lists only the shop rows recorded inside it, page by page', async () => {
  const at = (iso: string) => new Date(iso);
  await event({ created_at: at('2026-11-30T16:59:59.999Z') });
  const inside = await Promise.all(
    ['2026-11-30T17:00:00.000Z', '2026-12-01T09:00:00.000Z'].map((iso) =>
      event({ created_at: at(iso) })
    )
  );
  await event({ created_at: at('2026-12-01T17:00:00.000Z') });
  await event({ merchant_id: other, created_at: at('2026-12-01T09:00:00.000Z') });
  // One Vietnam day: [00:00 +07:00, next 00:00 +07:00).
  const range = {
    entity_type: kind,
    from: '2026-12-01T00:00:00+07:00',
    to: '2026-12-02T00:00:00+07:00',
  };
  const seen: string[] = [];
  let cursor: string | null = null;
  do {
    const query: Record<string, string> = { ...range, limit: '1' };
    if (cursor) query.cursor = cursor;
    const page: AuditLogListResponse = (await list(query).expect(200)).body;
    seen.push(...page.data.items.map((item) => item.id));
    cursor = page.data.next_cursor;
  } while (cursor);
  assert.deepEqual(seen, [inside[1].id, inside[0].id]);
  const first: AuditLogListResponse = (await list({ ...range, limit: '1' }).expect(200)).body;
  const moved = { ...range, to: '2026-12-03T00:00:00+07:00', cursor: first.data.next_cursor ?? '' };
  assert.equal((await list(moved).expect(400)).body.error.fields[0].field, 'cursor');
  const reversed = await list({ ...range, from: range.to, to: range.from }).expect(400);
  assert.deepEqual(reversed.body.error.fields[0], {
    field: 'to',
    code: 'INVALID_RANGE',
    message: reversed.body.error.fields[0].message,
  });
  const impossible = await list({ from: '2026-02-30T00:00:00Z' }).expect(400);
  assert.equal(impossible.body.error.fields[0].code, 'INVALID_DATE_TIME');
});

test('AC-ADM-03-15 every offset and four-digit year the parser accepts filters at the database', async () => {
  const type = `Fy${randomBytes(8).toString('hex')}`;
  const row = await event({ entity_type: type, created_at: new Date('2026-11-30T08:30:00.000Z') });
  const ids = async (query: Record<string, string>) =>
    (await list({ entity_type: type, ...query }).expect(200)).body.data.items.map(
      (item: AuditLogItem) => item.id
    );
  // +16:00 is a valid RFC 3339 offset that a raw PostgreSQL timestamptz cast rejects.
  assert.deepEqual(await ids({ from: '2026-12-01T00:00:00+16:00', to: '2026-11-30T09:00:00Z' }), [
    row.id,
  ]);
  assert.deepEqual(await ids({ from: '2026-11-30T08:30:00.000001Z' }), []);
  assert.deepEqual(await ids({ from: '0999-01-01T00:00:00Z' }), [row.id]);
  assert.deepEqual(
    await ids({ from: '0000-01-01T00:00:00+01:00', to: '0999-01-01T00:00:00Z' }),
    []
  );
});

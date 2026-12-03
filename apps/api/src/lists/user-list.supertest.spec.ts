import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

// FEAT-COM-02 A3b: GET /api/v1/users adopts the shared list parameters, against PostgreSQL.
const shop = randomUUID();
const other = randomUUID();
const run = randomUUID().slice(0, 8);
const previousDatabaseUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
const ids: Record<string, string> = {};

// Rows created within one millisecond would share created_at and fall back to the id tie-break,
// so each fixture gets its own created_at, one second apart, in creation order.
const createdFrom = Date.now();
let created = 0;

function user(merchant_id: string, key: string, full_name: string, role: RoleEnum, status: string) {
  const created_at = new Date(createdFrom + 1000 * created++);
  const email = `ul-${run}-${key}-${merchant_id.slice(0, 8)}@example.test`;
  return db.user.create({
    data: { merchant_id, full_name, email, password_hash: 'fixture', role, status, created_at },
  });
}

async function ownerToken() {
  const row = await user(shop, 'owner', 'Zulu owner', 'OWNER', 'active');
  ids.owner = row.id;
  return sessionToken(row.id, 'OWNER');
}

async function sessionToken(userId: string, role: RoleEnum) {
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: userId, sid, mid: shop, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  const { SessionService } = await import('../session/session.service.js');
  await app.get(SessionService).create({ sessionId: sid, userId, merchantId: shop, token });
  return token;
}

function list(query: Record<string, unknown> = {}, correlation = randomUUID()) {
  return request(app.getHttpServer())
    .get('/api/v1/users')
    .query(query)
    .set('x-correlation-id', correlation)
    .set('Authorization', `Bearer ${owner}`);
}

const idsOf = (body: { data: { id: string }[] }) => body.data.map((u) => u.id);

before(async () => {
  // CI copies .env.example without exporting DATABASE_URL; that database is the runner's own.
  const ciDatabaseUrl =
    process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined;
  const url = previousDatabaseUrl?.trim().replace(/^["']|["']$/g, '') || ciDatabaseUrl;
  if (!url) throw new Error('[FAIL_CLOSED] List Supertests require an injected DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: `${id}`, name: 'User list shop' })),
  });
  owner = await ownerToken();
  for (const [key, name, role, status] of [
    ['a', 'Bravo', 'OPS_CSKH', 'active'],
    ['b', 'Alpha', 'WAREHOUSE', 'suspended'],
    ['c', 'Bravo', 'OPS_CSKH', 'active'],
    ['d', 'Delta', 'ACCOUNTANT', 'disabled'],
  ] as const) {
    ids[key] = (await user(shop, key, name, role, status)).id;
  }
  // A foreign user shares a name, role, status and the run token in its email.
  ids.f = (await user(other, 'a', 'Alpha', 'OPS_CSKH', 'active')).id;
});

after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
  } finally {
    await app?.close();
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
  }
});

test('AC-COM-02-10 omitted parameters keep the first users page, newest first', async () => {
  const correlation = randomUUID();
  const body = (await list({}, correlation).expect(200)).body;
  assert.deepEqual(idsOf(body), [ids.d, ids.c, ids.b, ids.a, ids.owner]);
  assert.deepEqual(body.meta, {
    page: 1,
    limit: 20,
    total: 5,
    total_pages: 1,
    correlation_id: correlation,
  });
  assert.equal(body.data[0].status, 'DISABLED');
  assert.equal(body.data[0].password_hash, undefined);
});

test('AC-COM-02-10 pages, filters, searches and sorts users with a shared total', async () => {
  const seen: string[] = [];
  for (let page = 1; page <= 3; page++) {
    const body = (await list({ page, limit: 2 }).expect(200)).body;
    assert.deepEqual(
      [body.meta.page, body.meta.limit, body.meta.total, body.meta.total_pages],
      [page, 2, 5, 3]
    );
    seen.push(...idsOf(body));
  }
  assert.equal(new Set(seen).size, 5);
  const suspended = (await list({ status: 'SUSPENDED' }).expect(200)).body;
  assert.deepEqual([suspended.meta.total, idsOf(suspended)], [1, [ids.b]]);
  const ops = (await list({ role: 'OPS_CSKH', limit: 1 }).expect(200)).body;
  assert.deepEqual([ops.meta.total, ops.data.length], [2, 1]);
  const bravo = [ids.a, ids.c].sort();
  const ascending: string[] = [];
  for (let page = 1; page <= 5; page++) {
    ascending.push(...idsOf((await list({ sort: 'full_name', limit: 1, page }).expect(200)).body));
  }
  assert.deepEqual(ascending, [ids.b, ...bravo, ids.d, ids.owner]);
  const descending = (await list({ sort: '-full_name', status: 'ACTIVE' }).expect(200)).body;
  assert.deepEqual(idsOf(descending), [ids.owner, ...bravo]);
  const search = (await list({ search: `ul-${run}-a-` }).expect(200)).body;
  assert.deepEqual([idsOf(search), search.meta.total], [[ids.a], 1]);
});

test('AC-COM-02-10 rejects invalid users list input with the canonical envelope', async () => {
  for (const query of [
    { page: 0 },
    { page: 1.5 },
    { limit: 101 },
    { sort: 'phone' },
    { role: 'FINANCE' },
    { status: 'active' },
    { search: 'x'.repeat(101) },
    { merchant_id: other },
  ]) {
    const correlation = randomUUID();
    const res = await list(query, correlation).expect(400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.equal(res.body.meta.correlation_id, correlation);
    assert.equal(res.headers['x-correlation-id'], correlation);
    assert.equal(res.body.data, undefined);
  }
  for (const path of ['/api/v1/users?limit=1&limit=2', '/api/v1/users?search=a&search=b']) {
    const repeated = await request(app.getHttpServer())
      .get(path)
      .set('Authorization', `Bearer ${owner}`)
      .expect(400);
    assert.equal(repeated.body.error.code, 'VALIDATION_ERROR');
  }
});

test('AC-COM-02-10 never counts or returns users of another shop', async () => {
  const all = (await list({ limit: 100 }).expect(200)).body;
  assert.ok(!idsOf(all).includes(ids.f));
  assert.equal(all.meta.total, 5);
  const alpha = (await list({ search: 'Alpha' }).expect(200)).body;
  assert.deepEqual([idsOf(alpha), alpha.meta.total], [[ids.b], 1]);
});

test('AC-COM-02-10 D16 session and permission checks answer first, then input, before any users read', async () => {
  // OPS_CSKH holds no iam:manage_users. The guard reads only the caller's own user row.
  // It runs last: the extra shop user would change the totals asserted above.
  const ops = await user(shop, 'ops', 'Ops no permission', 'OPS_CSKH', 'active');
  const opsToken = await sessionToken(ops.id, 'OPS_CSKH');
  const { UsersService } = await import('../users/users.service.js');
  const service = app.get(UsersService);
  const original = service.listUsers;
  let reads = 0;
  service.listUsers = (async (...args: Parameters<typeof original>) => {
    reads += 1;
    return original.apply(service, args);
  }) as typeof original;
  try {
    const invalid = '/api/v1/users?page=0&limit=500&sort=phone';
    const anonymous = await request(app.getHttpServer()).get(invalid).expect(401);
    assert.equal(anonymous.body.error.code, 'UNAUTHENTICATED');
    const denied = await request(app.getHttpServer())
      .get(invalid)
      .set('Authorization', `Bearer ${opsToken}`)
      .expect(403);
    assert.equal(denied.body.error.code, 'FORBIDDEN');
    const rejected = await request(app.getHttpServer())
      .get(invalid)
      .set('Authorization', `Bearer ${owner}`)
      .expect(400);
    assert.equal(rejected.body.error.code, 'VALIDATION_ERROR');
    const fields = rejected.body.error.fields.map((f: { field: string }) => f.field).sort();
    assert.deepEqual(fields, ['limit', 'page', 'sort']);
    assert.equal(rejected.body.data, undefined);
    assert.equal(reads, 0);
    await list({ page: 1 }).expect(200);
    assert.equal(reads, 1);
  } finally {
    service.listUsers = original;
  }
});

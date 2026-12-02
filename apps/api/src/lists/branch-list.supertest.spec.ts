import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { ListBranchesResponse } from '@shipde/contracts';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

// FEAT-COM-02 A3a: GET /api/v1/branches adopts the shared list parameters, against PostgreSQL.
const shop = randomUUID();
const other = randomUUID();
const run = randomUUID().slice(0, 8);
const previousDatabaseUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
const ids: Record<string, string> = {};

async function token(role: RoleEnum, store_scopes: string[]) {
  const user = await db.user.create({
    data: {
      merchant_id: shop,
      full_name: 'Branch list fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes,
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
  return token;
}

// Rows created within one millisecond share created_at and fall back to the random-id tie-break,
// so each fixture gets its own created_at, one second apart, in creation order.
const createdFrom = Date.now();
let created = 0;

function branch(merchant_id: string, code: string, name: string, extra = {}) {
  const created_at = new Date(createdFrom + 1000 * created++);
  return db.branch.create({ data: { merchant_id, name, code, created_at, ...extra } });
}

function list(query: Record<string, unknown> = {}, bearer = owner, correlation = randomUUID()) {
  return request(app.getHttpServer())
    .get('/api/v1/branches')
    .query(query)
    .set('x-correlation-id', correlation)
    .set('Authorization', `Bearer ${bearer}`);
}

const idsOf = (body: ListBranchesResponse) => body.data.branches.map((b) => b.id);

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
    data: [shop, other].map((id) => ({ id, code: `${id}`, name: 'Branch list shop' })),
  });
  // Created oldest first; the default branch is newest so the previous order is observable.
  for (const [key, name, status] of [
    ['1', 'Bravo', 'ACTIVE'],
    ['2', 'Alpha', 'INACTIVE'],
    ['3', 'Bravo', 'ACTIVE'],
  ] as const) {
    ids[key] = (await branch(shop, `B${run}-${key}`, name, { status })).id;
  }
  // A code shaped like a UUID is granted by code, as the branch detail grants it.
  ids.u = (await branch(shop, randomUUID(), 'Charlie', { status: 'INACTIVE' })).id;
  ids.d = (await branch(shop, `B${run}-D`, 'Delta', { is_default: true })).id;
  ids.f = (await branch(other, `B${run}-1`, 'Alpha')).id;
  owner = await token('OWNER', []);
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

test('AC-COM-02-10 omitted parameters keep the previous branch response', async () => {
  const correlation = randomUUID();
  const body = (await list({}, owner, correlation).expect(200)).body;
  assert.deepEqual(idsOf(body), [ids.d, ids['1'], ids['2'], ids['3'], ids.u]);
  assert.equal(body.data.can_edit, true);
  assert.deepEqual(body.meta, { correlation_id: correlation, total: 5, page: 1, limit: null });
});

test('AC-COM-02-10 pages, filters and sorts branches with a shared total', async () => {
  const seen: string[] = [];
  for (let page = 1; page <= 3; page++) {
    const body = (await list({ page, limit: 2 }).expect(200)).body;
    assert.deepEqual([body.meta.page, body.meta.limit, body.meta.total], [page, 2, 5]);
    seen.push(...idsOf(body));
  }
  assert.equal(new Set(seen).size, 5);
  const inactive = (await list({ status: 'INACTIVE', limit: 1 }).expect(200)).body;
  assert.deepEqual([inactive.meta.total, idsOf(inactive)], [2, [ids['2']]]);
  const bravo = [ids['1'], ids['3']].sort();
  const ascending: string[] = [];
  for (let page = 1; page <= 5; page++) {
    ascending.push(...idsOf((await list({ sort: 'name', limit: 1, page }).expect(200)).body));
  }
  assert.deepEqual(ascending, [ids['2'], ...bravo, ids.u, ids.d]);
  const descending = (await list({ sort: '-name', status: 'ACTIVE' }).expect(200)).body;
  assert.deepEqual(idsOf(descending), [ids.d, ...bravo]);
});

test('AC-COM-02-10 rejects invalid branch list input with the canonical envelope', async () => {
  for (const query of [
    { page: 0 },
    { limit: 101 },
    { sort: 'phone' },
    { status: 'active' },
    { merchant_id: other },
  ]) {
    const correlation = randomUUID();
    const res = await list(query, owner, correlation).expect(400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.equal(res.body.meta.correlation_id, correlation);
    assert.equal(res.headers['x-correlation-id'], correlation);
    assert.equal(res.body.data, undefined);
  }
  const repeated = await request(app.getHttpServer())
    .get('/api/v1/branches?limit=1&limit=2')
    .set('Authorization', `Bearer ${owner}`)
    .expect(400);
  assert.equal(repeated.body.error.code, 'VALIDATION_ERROR');
});

test('AC-COM-02-10 never counts or returns foreign or out-of-scope branches', async () => {
  const all = (await list({ limit: 100 }).expect(200)).body;
  assert.ok(!idsOf(all).includes(ids.f));
  assert.ok(all.data.branches.every((b: { merchant_id: string }) => b.merchant_id === shop));
  const byId = (await list({ status: 'ACTIVE' }, await token('OPS_CSKH', [ids['3']])).expect(200))
    .body;
  assert.deepEqual([idsOf(byId), byId.meta.total, byId.data.can_edit], [[ids['3']], 1, false]);
  const uuidCode = all.data.branches.find((b: { id: string }) => b.id === ids.u)!.code;
  // The foreign branch shares the code B<run>-1 and its id is in scope; neither grants it.
  const scoped = await token('OPS_CSKH', [`B${run}-1`, uuidCode, ids.f]);
  const byCode = (await list({ limit: 5 }, scoped).expect(200)).body;
  assert.deepEqual(idsOf(byCode).sort(), [ids['1'], ids.u].sort());
  assert.equal(byCode.meta.total, 2);
  const none = (await list({}, await token('OPS_CSKH', [])).expect(200)).body;
  assert.deepEqual([none.data.branches, none.meta.total], [[], 0]);
});

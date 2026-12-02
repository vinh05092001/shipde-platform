import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { ListWarehousesResponse } from '@shipde/contracts';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

// FEAT-COM-02 A1: GET /api/v1/warehouses as the first shared-list consumer, against PostgreSQL.
const shop = randomUUID();
const other = randomUUID();
const previousDatabaseUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
const ids: Record<string, string> = {};

async function token(role: RoleEnum, warehouse_scopes: string[]) {
  const user = await db.user.create({
    data: {
      merchant_id: shop,
      full_name: 'List fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      warehouse_scopes,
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

function warehouse(merchant_id: string, key: string, name: string, extra = {}) {
  return db.warehouse.create({
    data: {
      merchant_id,
      created_at: new Date(createdFrom + 1000 * created++),
      name,
      code: `L${key}`,
      contact_name: 'Kho',
      contact_phone: '0900000000',
      address_line: '1 Fixture',
      district: 'Q1',
      city: 'HCM',
      address_json: {},
      ...extra,
    },
  });
}

function list(query: Record<string, unknown> = {}, bearer = owner, correlation = randomUUID()) {
  return request(app.getHttpServer())
    .get('/api/v1/warehouses')
    .query(query)
    .set('x-correlation-id', correlation)
    .set('Authorization', `Bearer ${bearer}`);
}

const names = (body: ListWarehousesResponse) => body.data.map((w) => w.name);

before(async () => {
  const ciDatabaseUrl =
    process.env.CI === 'true' || process.env.CI === '1'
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'List shop' })),
  });
  // Created oldest first; the default warehouse is newest so the legacy order is observable.
  for (const [key, name, status] of [
    ['1', 'Bravo', 'active'],
    ['2', 'Alpha', 'inactive'],
    ['3', 'Bravo', 'active'],
    ['4', 'Charlie', 'inactive'],
  ] as const) {
    ids[key] = (await warehouse(shop, key, name, { status })).id;
  }
  ids.d = (await warehouse(shop, 'D', 'Delta', { is_default: true })).id;
  await warehouse(other, '1', 'Alpha');
  await warehouse(other, '2', 'Bravo', { status: 'inactive' });
  owner = await token('OWNER', ['*']);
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

test('AC-COM-02-01 returns the requested page with shared metadata', async () => {
  const first = (await list({ page: 1, limit: 2 }).expect(200)).body;
  const second = (await list({ page: 2, limit: 2 }).expect(200)).body;
  const third = (await list({ page: 3, limit: 2 }).expect(200)).body;
  assert.deepEqual(second.meta.page, 2);
  assert.deepEqual([second.meta.limit, second.meta.total], [2, 5]);
  const seen = [...first.data, ...second.data, ...third.data].map((w: { id: string }) => w.id);
  assert.equal(new Set(seen).size, 5);
  assert.deepEqual((await list({ page: 4, limit: 2 }).expect(200)).body.data, []);
});

test('AC-COM-02-02 omitted parameters keep the full legacy response', async () => {
  const correlation = randomUUID();
  const res = await list({}, owner, correlation).expect(200);
  assert.deepEqual(
    res.body.data.map((w: { id: string }) => w.id),
    [ids.d, ids['1'], ids['2'], ids['3'], ids['4']]
  );
  assert.deepEqual(res.body.meta, { correlation_id: correlation, total: 5, page: 1, limit: null });
});

test('AC-COM-02-03 rejects invalid input with the canonical envelope', async () => {
  for (const query of [
    { page: 0 },
    { limit: 101 },
    { limit: '2.5' },
    { sort: 'contact_phone' },
    { status: 'deleted' },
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
    .get('/api/v1/warehouses?limit=1&limit=2')
    .set('Authorization', `Bearer ${owner}`)
    .expect(400);
  assert.equal(repeated.body.error.code, 'VALIDATION_ERROR');
});

test('AC-COM-02-04 filters rows and total by status', async () => {
  const res = (await list({ status: 'inactive', limit: 1 }).expect(200)).body;
  assert.equal(res.meta.total, 2);
  assert.deepEqual(names(res), ['Alpha']);
  const active = (await list({ status: 'active' }).expect(200)).body;
  assert.deepEqual(names(active).sort(), ['Bravo', 'Bravo', 'Delta']);
  assert.equal(active.meta.total, 3);
});

test('AC-COM-02-05 sorts both directions with a deterministic tie-breaker', async () => {
  const bravo = [ids['1'], ids['3']].sort();
  const ascending: string[] = [];
  for (let page = 1; page <= 5; page++) {
    const body = (await list({ sort: 'name', limit: 1, page }).expect(200)).body;
    ascending.push(body.data[0].id);
  }
  assert.deepEqual(ascending, [ids['2'], ...bravo, ids['4'], ids.d]);
  const descending = (await list({ sort: '-name' }).expect(200)).body;
  assert.deepEqual(names(descending), ['Delta', 'Charlie', 'Bravo', 'Bravo', 'Alpha']);
  assert.deepEqual(
    descending.data.slice(2, 4).map((w: { id: string }) => w.id),
    bravo
  );
});

test('AC-COM-02-06 never counts or returns foreign or out-of-scope warehouses', async () => {
  const all = (await list({ sort: 'name' }).expect(200)).body;
  assert.ok(all.data.every((w: { merchant_id: string }) => w.merchant_id === shop));
  const scoped = await token('WAREHOUSE', [ids['3']]);
  const own = (await list({ status: 'active' }, scoped).expect(200)).body;
  assert.deepEqual(
    own.data.map((w: { id: string }) => w.id),
    [ids['3']]
  );
  assert.equal(own.meta.total, 1);
  // A code-only scope never binds the non-UUID code to the uuid id column.
  const byCode = (await list({ limit: 5 }, await token('WAREHOUSE', ['L1', 'L4'])).expect(200))
    .body;
  assert.deepEqual(
    byCode.data.map((w: { id: string }) => w.id).sort(),
    [ids['1'], ids['4']].sort()
  );
  assert.equal(byCode.meta.total, 2);
  const none = (await list({}, await token('WAREHOUSE', [])).expect(200)).body;
  assert.deepEqual([none.data, none.meta.total], [[], 0]);
});

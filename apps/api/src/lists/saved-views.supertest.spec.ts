import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type {
  SavedListViewApplyResponse,
  SavedListViewListResponse,
  SavedListViewResponse,
} from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const VIEWS = '/api/v1/lists/warehouses/views';
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let sibling: string;
let otherOwner: string;

const body = {
  name: `Kho đang hoạt động ${randomUUID().slice(0, 8)}`,
  query: { status: 'active', sort: '-name', limit: '20' },
  columns: ['name', 'code', 'status'],
};

async function session(merchant: string, role: RoleEnum) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Saved view fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: merchant, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  const { SessionService } = await import('../session/session.service.js');
  await app
    .get(SessionService)
    .create({ sessionId: sid, userId: user.id, merchantId: merchant, token });
  return token;
}

const server = () => app.getHttpServer();
const auth = (req: request.Test, token: string | null) =>
  (token === null ? req : req.set('Authorization', `Bearer ${token}`)).set(
    'x-correlation-id',
    randomUUID()
  );
const post = (token: string | null, payload: object = body) =>
  auth(request(server()).post(VIEWS), token).send(payload);
const get = (token: string | null, path = '') =>
  auth(request(server()).get(`${VIEWS}${path}`), token);
const del = (token: string | null, path: string) =>
  auth(request(server()).delete(`${VIEWS}${path}`), token);

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
}

const rows = () => db.savedListView.count({ where: { merchant_id: { in: [shop, other] } } });

before(async () => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'
  // (CI copies .env.example and does not export DATABASE_URL). Never on CI=1 alone; else fail fast.
  const url =
    previousUrl
      ?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (
    !parsed ||
    !/^postgres(ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Saved view Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Production order (body-parsers.ts): route-scoped readers run before Nest's global JSON parser.
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Saved view shop' })),
  });
  owner = await session(shop, 'OWNER');
  sibling = await session(shop, 'OPS_CSKH');
  otherOwner = await session(other, 'OWNER');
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

test('AC-COM-02-07 the owner saves a view stored for its tenant, user and list', async () => {
  const res = await post(owner);
  assert.equal(res.status, 201);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  const view = (res.body as SavedListViewResponse).data;
  assert.equal(view.name, body.name);
  assert.deepEqual(view.query, body.query);
  assert.deepEqual(view.columns, body.columns);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  const row = await db.savedListView.findFirstOrThrow({
    where: { id: view.id, merchant_id: shop },
  });
  assert.equal(row.list_key, 'warehouses');
  const ownerId = (await db.user.findFirstOrThrow({ where: { merchant_id: shop, role: 'OWNER' } }))
    .id;
  assert.equal(row.user_id, ownerId);
  const audit = await db.auditLog.findFirstOrThrow({
    where: { merchant_id: shop, entity_type: 'SavedListView', entity_id: view.id },
  });
  assert.equal(audit.action, 'saved_list_view.created');
  assert.doesNotMatch(JSON.stringify(audit.new_value), /Kho|active|-name/);

  const list = await get(owner);
  assert.equal(list.status, 200);
  assert.deepEqual(
    (list.body as SavedListViewListResponse).data.map((v) => v.id),
    [view.id]
  );
  denied(await post(owner), 409, 'CONFLICT');
});

test('AC-COM-02-07 an invalid or malformed view is rejected canonically and stores nothing', async () => {
  const before = await rows();
  const invalid = await post(owner, { ...body, name: 'Khác', columns: ['password_hash'] });
  denied(invalid, 400, 'VALIDATION_ERROR');
  assert.equal(invalid.body.error.fields[0].field, 'columns');
  denied(
    await post(owner, { ...body, name: 'Khác', query: { merchant_id: other } }),
    400,
    'VALIDATION_ERROR'
  );
  denied(
    await post(owner, { ...body, name: 'Khác', query: { sort: 'secret' } }),
    400,
    'VALIDATION_ERROR'
  );
  const malformed = await auth(request(server()).post(VIEWS), owner)
    .set('Content-Type', 'application/json')
    .send('{"name":');
  denied(malformed, 400, 'VALIDATION_ERROR');
  denied(await post(owner, { ...body, name: 'x'.repeat(17 * 1024) }), 413, 'PAYLOAD_TOO_LARGE');
  denied(
    await auth(request(server()).post('/api/v1/lists/unregistered/views'), owner).send(body),
    404,
    'RESOURCE_NOT_FOUND'
  );
  denied(await post(null), 401, 'UNAUTHENTICATED');
  assert.equal(await rows(), before);
});

test('AC-COM-02-08 only the owner applies and deletes; others get 404 and change nothing', async () => {
  const created = await post(owner, { ...body, name: 'Theo mã', query: { sort: 'code' } });
  assert.equal(created.status, 201);
  const id = (created.body as SavedListViewResponse).data.id;

  const applied = await get(owner, `/${id}`);
  assert.equal(applied.status, 200);
  assert.equal((applied.body as SavedListViewApplyResponse).data.query_string, 'sort=code');

  for (const intruder of [sibling, otherOwner]) {
    const read = await get(intruder, `/${id}`);
    denied(read, 404, 'RESOURCE_NOT_FOUND');
    const missing = await get(intruder, `/${randomUUID()}`);
    assert.deepEqual(missing.body.error, read.body.error);
    denied(await get(intruder, '/not-a-uuid'), 404, 'RESOURCE_NOT_FOUND');
    const undecodable = await get(intruder, '/%FF');
    denied(undecodable, 404, 'RESOURCE_NOT_FOUND');
    assert.doesNotMatch(undecodable.text, /%FF|decode/i);
    denied(await del(intruder, `/${id}`), 404, 'RESOURCE_NOT_FOUND');
    const theirs = await get(intruder);
    assert.equal(theirs.status, 200);
    assert.deepEqual((theirs.body as SavedListViewListResponse).data, []);
    assert.equal(await db.savedListView.count({ where: { id, merchant_id: shop } }), 1);
  }

  const removed = await del(owner, `/${id}`);
  assert.equal(removed.status, 204);
  assert.equal(await db.savedListView.count({ where: { id, merchant_id: shop } }), 0);
  const audit = await db.auditLog.count({
    where: { merchant_id: shop, entity_id: id, action: 'saved_list_view.deleted' },
  });
  assert.equal(audit, 1);
  denied(await del(owner, `/${id}`), 404, 'RESOURCE_NOT_FOUND');
  denied(await get(owner, `/${id}`), 404, 'RESOURCE_NOT_FOUND');
});

test('new saved-view lists keep their own permission and tenant boundaries', async () => {
  const domains = [
    { key: 'branches', query: { sort: '-name', status: 'INACTIVE' }, columns: ['name', 'code'] },
    {
      key: 'users',
      query: { search: 'Hà Nội', role: 'ACCOUNTANT' },
      columns: ['full_name', 'role'],
    },
  ];
  for (const { key, query, columns } of domains) {
    const path = `/api/v1/lists/${key}/views`;
    const payload = { ...body, query, columns };
    const create = () => request(server()).post(path);
    const stored = await auth(create(), owner).send(payload);
    assert.equal(stored.status, 201);
    const { id } = (stored.body as SavedListViewResponse).data;
    assert.equal(stored.body.data.list_key, key);
    assert.equal((await auth(request(server()).get(path), owner)).status, 200);
    const apply = await auth(request(server()).get(`${path}/${id}`), owner);
    assert.equal(apply.status, 200);
    assert.deepEqual(apply.body.data.query, query);
    denied(await get(owner, `/${id}`), 404, 'RESOURCE_NOT_FOUND');
    denied(
      await auth(request(server()).get(`${path}/${id}`), otherOwner),
      404,
      'RESOURCE_NOT_FOUND'
    );
    if (key === 'users') {
      denied(await auth(create(), sibling).send(payload), 403, 'FORBIDDEN');
      denied(await auth(request(server()).get(path), sibling), 403, 'FORBIDDEN');
      denied(await auth(request(server()).get(`${path}/${id}`), sibling), 403, 'FORBIDDEN');
      denied(await auth(request(server()).delete(`${path}/${id}`), sibling), 403, 'FORBIDDEN');
    }
    const deleted = await auth(request(server()).delete(`${path}/${id}`), owner);
    assert.equal(deleted.status, 204);
  }
});

import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { SupportAccessGrantResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const PATH = '/api/v1/support/access-grants';
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let ops: string;
let otherOwner: string;

async function session(merchant: string, role: RoleEnum) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Support access fixture',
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
const grant = (token: string, payload: object = { purpose: 'ONBOARDING', duration_hours: 24 }) =>
  request(server()).post(PATH).set('Authorization', `Bearer ${token}`).send(payload);
const revoke = (token: string) =>
  request(server()).post(`${PATH}/revoke-active`).set('Authorization', `Bearer ${token}`);
const grants = (merchant: string) =>
  db.supportAccessGrant.findMany({ where: { merchant_id: merchant } });

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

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
    !/^postgres(?:ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Support access Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Support access shop' })),
  });
  owner = await session(shop, 'OWNER');
  ops = await session(shop, 'OPS_CSKH'); // no iam:shop_config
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

test('AC-SEC-02-01 the owner grants, cannot double-grant, revokes and grants again, all audited', async () => {
  const first = await grant(owner);
  assert.equal(first.status, 201);
  const created = (first.body as SupportAccessGrantResponse).data;
  assert.equal(created.status, 'ACTIVE');
  assert.equal(created.purpose, 'ONBOARDING');
  assert.equal(Date.parse(created.expires_at) - Date.parse(created.granted_at), 24 * 3600 * 1000);
  denied(await grant(owner, { purpose: 'DATA_CORRECTION', duration_hours: 2 }), 409, 'CONFLICT');
  const ended = await revoke(owner);
  assert.equal(ended.status, 200);
  assert.equal(ended.body.data.id, created.id);
  assert.equal(ended.body.data.status, 'REVOKED');
  denied(await revoke(owner), 409, 'CONFLICT');
  assert.equal((await grant(owner, { purpose: 'SUPPORT_REQUEST', duration_hours: 1 })).status, 201);
  const audit = await db.auditLog.findMany({
    where: { merchant_id: shop, entity_type: 'support_access_grant', entity_id: created.id },
    orderBy: { created_at: 'asc' },
  });
  assert.deepEqual(
    audit.map((a) => a.action),
    ['support_access.granted', 'support_access.revoked']
  );
});

test('AC-SEC-02-02 malformed, duplicate-key, extra-key and oversized bodies write nothing', async () => {
  const before = (await grants(shop)).length;
  const raw = (text: string) =>
    request(server())
      .post(PATH)
      .set('Authorization', `Bearer ${owner}`)
      .set('Content-Type', 'application/json')
      .send(text);
  denied(
    await raw('{"purpose":"ONBOARDING","duration_hours":2,"duration_hours":2}'),
    400,
    'VALIDATION_ERROR'
  );
  denied(
    await raw('{"purpose":"ONBOARDING","duration_hours":2.0000000000000001}'),
    400,
    'VALIDATION_ERROR'
  );
  const extra = await grant(owner, {
    purpose: 'ONBOARDING',
    duration_hours: 2,
    merchant_id: other,
  });
  denied(extra, 400, 'VALIDATION_ERROR');
  assert.equal(extra.body.error.fields[0].code, 'UNKNOWN_FIELD');
  denied(
    await raw(`{"purpose":"${'x'.repeat(2000)}","duration_hours":2}`),
    413,
    'PAYLOAD_TOO_LARGE'
  );
  denied(await revoke(owner).send({ any: 1 }), 400, 'VALIDATION_ERROR');
  assert.equal((await grants(shop)).length, before);
  assert.equal((await grants(other)).length, 0);
});

test('AC-SEC-02-03 sessions and the shop configuration grant are enforced on both routes', async () => {
  const before = (await grants(shop)).length;
  denied(
    await request(server()).post(PATH).send({ purpose: 'ONBOARDING', duration_hours: 1 }),
    401,
    'UNAUTHENTICATED'
  );
  denied(await request(server()).post(`${PATH}/revoke-active`), 401, 'UNAUTHENTICATED');
  denied(await grant(ops), 403, 'FORBIDDEN');
  denied(await revoke(ops), 403, 'FORBIDDEN');
  const active = await db.supportAccessGrant.findMany({
    where: { merchant_id: shop, revoked_at: null },
  });
  assert.equal(active.length, 1, 'the denied revoke left the active grant alone');
  assert.equal((await grants(shop)).length, before);
});

test('AC-SEC-02-04 another shop neither revokes nor is blocked by this shop grant', async () => {
  denied(await revoke(otherOwner), 409, 'CONFLICT');
  const mine = await db.supportAccessGrant.findFirstOrThrow({
    where: { merchant_id: shop, revoked_at: null },
  });
  assert.equal(mine.revoked_by, null);
  const own = await grant(otherOwner);
  assert.equal(own.status, 201);
  const row = await db.supportAccessGrant.findUniqueOrThrow({ where: { id: own.body.data.id } });
  assert.equal(row.merchant_id, other);
  assert.equal((await revoke(otherOwner)).body.data.id, own.body.data.id);
  assert.equal(
    (await db.supportAccessGrant.findUniqueOrThrow({ where: { id: mine.id } })).revoked_at,
    null
  );
});

test('AC-SEC-02-05 an expired grant ends by itself: it neither blocks a new grant nor can be revoked', async () => {
  const hourAgo = Date.now() - 3600 * 1000;
  const expired = await db.supportAccessGrant.create({
    data: {
      merchant_id: other,
      purpose: 'CARRIER_CONNECTION',
      granted_by: randomUUID(),
      granted_at: new Date(hourAgo - 7200 * 1000),
      expires_at: new Date(hourAgo),
    },
  });
  await db.supportAccessGrant.updateMany({
    where: { merchant_id: other, revoked_at: null, id: { not: expired.id } },
    data: { revoked_at: new Date(), revoked_by: randomUUID() },
  });
  denied(await revoke(otherOwner), 409, 'CONFLICT');
  const fresh = await grant(otherOwner, { purpose: 'DATA_CORRECTION', duration_hours: 72 });
  assert.equal(fresh.status, 201);
  assert.equal(fresh.body.data.status, 'ACTIVE');
  const stillExpired = await db.supportAccessGrant.findUniqueOrThrow({ where: { id: expired.id } });
  assert.equal(stillExpired.revoked_at, null);
});

import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { CarrierCodeEnum, RoleEnum } from '@prisma/client';
import type { CarrierFallbackResponse } from '@shipde/contracts';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';

const tenants: string[] = [];
const MARKER = 'CREDENTIAL_FIXTURE_MARKER';
let app: INestApplication;
let db: PrismaService;
let previousUrl: string | undefined;

before(async () => {
  previousUrl = process.env.DATABASE_URL;
  const ciDatabaseUrl =
    process.env.CI === 'true' || process.env.CI === '1'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined;
  const url =
    process.env.DATABASE_URL?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() || ciDatabaseUrl;
  if (!url)
    throw new Error('[FAIL_CLOSED] DATABASE_URL must be explicitly injected for fallback tests.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = module.createNestApplication();
  app.useLogger(false);
  await app.init();
  await app.get(RbacService).ensurePlatformSeed();
  db = app.get(PrismaService);
});

after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: tenants } } });
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

async function login(merchant_id: string, role: RoleEnum = 'OWNER', accounts = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id,
      role,
      status: 'active',
      full_name: 'Fallback test',
      email: randomUUID() + '@example.invalid',
      password_hash: 'unused',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: accounts,
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: merchant_id, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      id: sid,
      merchant_id,
      user_id: user.id,
      device_id: sid,
      status: 'ACTIVE',
      expires_at: new Date(Date.now() + 3600000),
      session_token_hash: createHash('sha256').update(token).digest('hex'),
    },
  });
  return token;
}

async function shop() {
  const id = randomUUID();
  tenants.push(id);
  await db.merchant.create({ data: { id, name: 'Fallback test', code: id } });
  return { id, owner: await login(id) };
}

async function account(merchant_id: string, carrier_code: CarrierCodeEnum, status: string) {
  const row = await db.carrierAccount.create({
    data: {
      merchant_id,
      carrier_code,
      label: randomUUID(),
      encrypted_credentials: MARKER,
      external_account_ref: MARKER.slice(0, 20),
      status,
      environment: 'sandbox',
      permission_profile: 'ACTION',
    },
  });
  return row.id;
}

function get(id: string, token?: string, correlation = randomUUID() as string) {
  const req = request(app.getHttpServer())
    .get(`/api/v1/carrier-accounts/${id}/fallback`)
    .set('x-correlation-id', correlation);
  return token ? req.set('Authorization', 'Bearer ' + token) : req;
}

function item(body: CarrierFallbackResponse, capability: string) {
  const found = body.data.capabilities.find((i) => i.capability === capability);
  assert.ok(found, capability);
  return { state: found.state, channel: found.channel, reason: found.reason };
}

test('AC-CAR-09-03 an owner sees, per capability, the API path or an explicit manual/file fallback for a scoped account', async () => {
  const s = await shop();
  const ghn = await account(s.id, 'GHN', 'ACTIVE');
  const vtp = await account(s.id, 'VIETTEL_POST', 'TESTING');
  const correlation = randomUUID();
  const res = await get(ghn, s.owner, correlation).expect(200);
  const body: CarrierFallbackResponse = res.body;
  assert.equal(body.meta.correlation_id, correlation);
  assert.equal(res.headers['x-correlation-id'], correlation);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.deepEqual(
    { id: body.data.account_id, code: body.data.carrier_code, status: body.data.account_status },
    { id: ghn, code: 'GHN', status: 'ACTIVE' }
  );
  assert.equal(body.data.evidence_date, '2026-08-24');
  assert.equal(body.data.capabilities.length, 17);
  assert.deepEqual(item(body, 'CREATE_SHIPMENT'), {
    state: 'API_READY',
    channel: 'API',
    reason: null,
  });
  assert.deepEqual(item(body, 'SETTLEMENT'), {
    state: 'UNSUPPORTED',
    channel: 'FILE',
    reason: 'UNVERIFIED',
  });
  assert.ok(!JSON.stringify(res.body).includes(MARKER.slice(0, 20)));

  const pending: CarrierFallbackResponse = (await get(vtp, s.owner).expect(200)).body;
  assert.ok(pending.data.capabilities.every((i) => i.channel !== 'API'));
  assert.deepEqual(item(pending, 'CREATE_SHIPMENT'), {
    state: 'UNSUPPORTED',
    channel: 'MANUAL',
    reason: 'PARTNER_CONFIRMATION_REQUIRED',
  });
  // A repeated read is safe and changes nothing.
  await get(ghn, s.owner).expect(200);
  const row = await db.carrierAccount.findFirstOrThrow({ where: { id: ghn, merchant_id: s.id } });
  assert.equal(row.status, 'ACTIVE');
});

test('AC-CAR-09-04 missing session and missing permission return canonical errors with the request correlation', async () => {
  const s = await shop();
  const id = await account(s.id, 'GHN', 'ACTIVE');
  const correlation = randomUUID();
  const anonymous = await get(id, undefined, correlation).expect(401);
  assert.equal(anonymous.body.error.code, 'UNAUTHENTICATED');
  assert.deepEqual(anonymous.body.meta, { correlation_id: correlation });
  assert.equal(anonymous.body.data, undefined);

  const warehouse = await login(s.id, 'WAREHOUSE');
  const denied = await get(id, warehouse, correlation).expect(403);
  assert.equal(denied.body.error.code, 'FORBIDDEN');
  assert.deepEqual(denied.body.meta, { correlation_id: correlation });
  assert.equal(denied.body.data, undefined);
});

test('AC-CAR-09-05 foreign, missing and out-of-scope accounts are the same 404; a malformed ID is 400', async () => {
  const a = await shop();
  const b = await shop();
  const foreign = await account(a.id, 'GHN', 'ACTIVE');
  const own = await account(b.id, 'GHN', 'ACTIVE');
  const other = await account(b.id, 'GHTK', 'ACTIVE');
  const probes = [
    { id: foreign, token: b.owner },
    { id: randomUUID(), token: b.owner },
    { id: other, token: await login(b.id, 'OPS_CSKH', [own]) },
  ];
  const bodies = [];
  for (const probe of probes) {
    const res = await get(probe.id, probe.token).expect(404);
    assert.ok(res.body.meta.correlation_id);
    assert.ok(!JSON.stringify(res.body).includes(probe.id));
    bodies.push(res.body.error);
  }
  assert.deepEqual(bodies[0], bodies[1]);
  assert.deepEqual(bodies[0], bodies[2]);
  assert.equal(bodies[0].code, 'RESOURCE_NOT_FOUND');

  const scoped = await login(b.id, 'OPS_CSKH', [own]);
  assert.equal((await get(own, scoped).expect(200)).body.data.account_id, own);
  const malformed = await get('not-a-uuid', b.owner).expect(400);
  assert.equal(malformed.body.error.code, 'VALIDATION_ERROR');
  assert.ok(malformed.body.meta.correlation_id);
});

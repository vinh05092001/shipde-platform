import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { CarrierFallbackResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { CarrierCallRecorder } from '../carrier-health/carrier-call-recorder';
import type { CarrierIsolationService } from '../carrier-isolation/carrier-isolation.service';
import type { PrismaService } from '../prisma/prisma.service';

const tenants: string[] = [];
let app: INestApplication;
let db: PrismaService;
let recorder: CarrierCallRecorder;
let isolation: CarrierIsolationService;
let previousUrl: string | undefined;

before(async () => {
  previousUrl = process.env.DATABASE_URL;
  // CI copies .env.example and does not export DATABASE_URL; that database is the runner's own.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  if (!url || !/^postgres(?:ql)?:\/\/[^/]*@?[^/]+\/[^/?]+/.test(url))
    throw new Error('[FAIL_CLOSED] DATABASE_URL must name a PostgreSQL host and database.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { CarrierCallRecorder } = await import('../carrier-health/carrier-call-recorder.js');
  const { CarrierIsolationService } = await import(
    '../carrier-isolation/carrier-isolation.service.js'
  );
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = module.createNestApplication();
  app.useLogger(false);
  await app.init();
  await app.get(RbacService).ensurePlatformSeed();
  db = app.get(PrismaService);
  recorder = app.get(CarrierCallRecorder);
  isolation = app.get(CarrierIsolationService);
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

async function shop() {
  const merchant_id = randomUUID();
  tenants.push(merchant_id);
  await db.merchant.create({ data: { id: merchant_id, name: 'Fallback live', code: merchant_id } });
  const user = await db.user.create({
    data: {
      merchant_id,
      role: 'OWNER',
      status: 'active',
      full_name: 'Fallback live',
      email: randomUUID() + '@example.invalid',
      password_hash: 'unused',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: ['*'],
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: merchant_id, role: 'OWNER', st: 'ACTIVE' },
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
  return { merchant_id, token };
}

async function account(merchant_id: string) {
  const row = await db.carrierAccount.create({
    data: {
      merchant_id,
      carrier_code: 'GHN',
      label: randomUUID(),
      encrypted_credentials: 'unused',
      status: 'ACTIVE',
      environment: 'sandbox',
      permission_profile: 'ACTION',
    },
  });
  return row.id;
}

async function plan(id: string, token: string) {
  const res = await request(app.getHttpServer())
    .get(`/api/v1/carrier-accounts/${id}/fallback`)
    .set('Authorization', 'Bearer ' + token)
    .expect(200);
  const body = res.body as CarrierFallbackResponse;
  return (capability: string) => {
    const found = body.data.capabilities.find((i) => i.capability === capability);
    assert.ok(found, capability);
    return { state: found.state, channel: found.channel, reason: found.reason };
  };
}

const TEMPORARY = { state: 'UNAVAILABLE', channel: 'MANUAL', reason: 'TEMPORARILY_UNAVAILABLE' };
const READY = { state: 'API_READY', channel: 'API', reason: null };

test('AC-CAR-09-07 an open breaker or degraded health shows only that capability or account as temporarily unavailable', async () => {
  const s = await shop();
  const [tripped, degraded, calm] = [
    await account(s.merchant_id),
    await account(s.merchant_id),
    await account(s.merchant_id),
  ];
  // Five counted failures open the CREATE circuit of one account (FEAT-CAR-08 default policy).
  const key = { merchantId: s.merchant_id, accountId: tripped, capability: 'CREATE' };
  for (let i = 0; i < 5; i += 1) {
    await assert.rejects(isolation.run(key, () => Promise.reject(new Error('provider down'))));
  }
  // One failure in ten recent calls is DEGRADED health (FEAT-CAR-07 policy).
  for (let i = 0; i < 10; i += 1) {
    await recorder.record({
      merchant_id: s.merchant_id,
      account_id: degraded,
      operation: 'QUOTE',
      outcome: i === 0 ? 'TEMPORARILY_UNAVAILABLE' : 'SUCCEEDED',
      latency_ms: 100,
      occurred_at: new Date(Date.now() - (i + 1) * 1000),
    });
  }

  // AC-CAR-09-08 (D10): the browser spec stubs exactly this live answer.
  const fixtures = JSON.parse(
    readFileSync(resolve(__dirname, '../../../web/e2e/carrier-fallback-fixtures.json'), 'utf8')
  );
  const live = await request(app.getHttpServer())
    .get(`/api/v1/carrier-accounts/${tripped}/fallback`)
    .set('Authorization', 'Bearer ' + s.token)
    .expect(200);
  assert.deepEqual(Object.keys(live.body).sort(), ['data', 'meta', 'success']);
  assert.deepEqual(Object.keys(live.body.meta), ['correlation_id']);
  assert.deepEqual(live.body.data, { ...fixtures.plan.data, account_id: tripped });

  const t = await plan(tripped, s.token);
  assert.deepEqual(t('CREATE_SHIPMENT'), TEMPORARY);
  assert.deepEqual(t('CANCEL_BEFORE_PICKUP'), READY);
  assert.deepEqual(t('TRACKING_POLLING'), READY);

  const d = await plan(degraded, s.token);
  assert.deepEqual(d('CREATE_SHIPMENT'), TEMPORARY);
  assert.deepEqual(d('TRACKING_POLLING'), TEMPORARY);
  assert.equal(d('CLAIM_TICKET').state, 'UNSUPPORTED');

  const c = await plan(calm, s.token);
  assert.deepEqual(c('CREATE_SHIPMENT'), READY);
  assert.deepEqual(c('TRACKING_POLLING'), READY);
});

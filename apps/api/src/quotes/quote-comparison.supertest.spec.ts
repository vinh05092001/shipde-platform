import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { assertComparisonFacts } from './quote-handoff.fixture';
import { seedCarrierOutcomes } from './quote-reliability.fixture';
import type { CarrierQuoteClient, CarrierQuoteOutcome } from './carrier-quote-client';

const tenants: string[] = [];
const route = '/api/v1/shipping-options/comparison';
/** Accounts the stub was asked about, and how each answers; unknown accounts never settle. */
const asked: string[] = [];
const answers = new Map<string, CarrierQuoteOutcome>();
const stub: CarrierQuoteClient = {
  quote: (account) => {
    asked.push(account.id);
    const answer = answers.get(account.id);
    return answer ? Promise.resolve(answer) : new Promise(() => undefined);
  },
};
const previousUrl = process.env.DATABASE_URL;
let app: INestApplication;
let db: PrismaService;

before(async () => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'
  // (CI copies .env.example and does not export DATABASE_URL). Never on CI=1 alone; else fail fast.
  const url =
    process.env.DATABASE_URL?.trim() ||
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
    throw new Error('[FAIL_CLOSED] Comparison Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { CARRIER_QUOTE_CLIENT } = await import('./carrier-quote-client.js');
  const { CARRIER_ADDRESS_READER } = await import(
    '../carrier-address-mapping/carrier-address-gate.js'
  );
  const { everyCodeMapped } = await import(
    '../carrier-address-mapping/carrier-address-gate.unit-support.js'
  );
  const { FANOUT_LIMITS } = await import('./live-quotes.service.js');
  const { applyBodyParsers } = await import('../body-parsers.js');
  const module = await Test.createTestingModule({ imports: [AppModule] })
    // FEAT-ADR-02 D10: the address mapping is stubbed; its gate has its own specs.
    .overrideProvider(CARRIER_ADDRESS_READER)
    .useValue(everyCodeMapped)
    .overrideProvider(CARRIER_QUOTE_CLIENT)
    .useValue(stub)
    .overrideProvider(FANOUT_LIMITS)
    .useValue({ accountTimeoutMs: 300, budgetMs: 1000 })
    .compile();
  const express = module.createNestApplication<NestExpressApplication>();
  // Production order (main.ts): route-scoped readers, then the global JSON parser.
  applyBodyParsers(express, 5 * 1024 * 1024);
  app = express;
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

async function login(merchant_id: string, role: RoleEnum = 'OWNER', carrierScopes: string[] = []) {
  const user = await db.user.create({
    data: {
      merchant_id,
      role,
      status: 'active',
      full_name: 'Comparison test',
      email: randomUUID() + '@example.invalid',
      password_hash: 'unused',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: carrierScopes,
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
  await db.merchant.create({ data: { id, name: 'Comparison test', code: id } });
  return { id, owner: await login(id) };
}
async function account(merchant_id: string, carrier_code: 'GHN' | 'GHTK' = 'GHN') {
  const row = await db.carrierAccount.create({
    data: {
      merchant_id,
      carrier_code,
      label: randomUUID(),
      encrypted_credentials: randomUUID(),
      tier: 'L0_OBSERVE',
      status: 'ACTIVE',
      environment: 'sandbox',
      external_account_ref: '12345',
      permission_profile: 'OBSERVE',
    },
  });
  return row.id;
}
const body = {
  origin: { province_code: '79', district_code: '760', ward_code: '26734' },
  destination: { province_code: '01', district_code: '001', ward_code: '00001' },
  parcel: { weight_gram: 500, declared_value_vnd: 200000 },
  cod_amount_vnd: 150000,
};
function post(token: string | null, payload: unknown = body) {
  const req = request(app.getHttpServer()).post(route);
  if (token) req.set('Authorization', 'Bearer ' + token);
  return req.send(payload as object);
}
const sla = (min_days: number, max_days: number) => ({ min_days, max_days });

test('AC-SEL-01-05 owner gets cheapest, fastest and balanced badges over the live answers', async () => {
  const s = await shop();
  const [cheap, fast, hung] = [await account(s.id), await account(s.id), await account(s.id)];
  answers.set(cheap, {
    kind: 'QUOTED',
    options: [
      {
        service_code: 'ECO',
        total_fee_vnd: 20000,
        sla_days: sla(4, 6),
        fees: [{ code: 'BASE_FREIGHT', amount_vnd: 20000 }],
        vat_included: false,
      },
    ],
  });
  answers.set(fast, {
    kind: 'QUOTED',
    options: [
      { service_code: 'EXP', total_fee_vnd: 50000, expires_at: null, sla_days: sla(1, 1) },
      { service_code: 'STD', total_fee_vnd: 30000, expires_at: null, sla_days: sla(2, 3) },
    ],
  });
  const foreign = await shop();
  await seedCarrierOutcomes(db, s.id, cheap, 30);
  await seedCarrierOutcomes(db, foreign.id, await account(foreign.id), 71);
  const refused = await account(s.id);
  answers.set(refused, {
    kind: 'UNKNOWN_ERROR',
    reason_code: 'PROVIDER_ERROR',
    refusal_message: 'Cân nặng không hợp lệ',
  });
  const res = await post(s.owner).expect(200);
  assert.equal(res.body.data.options.length, 3);
  for (const option of res.body.data.options) {
    assert.equal(option.historical_performance, null);
    assert.deepEqual(option.reliability, {
      metric: 'DELIVERY_SUCCESS_RATE',
      scope: 'SHOP_CARRIER',
      window_days: 30,
      delivered: 26,
      settled: 30,
      rate: 26 / 30,
      level: 'INDICATIVE',
    });
  }
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(res.body.data.results.length, 4);
  assertComparisonFacts(res.body.data, cheap, refused);
  const timedOut = res.body.data.results.find(
    (r: { carrier_account_id: string }) => r.carrier_account_id === hung
  );
  assert.deepEqual([timedOut.availability, timedOut.reason_code], ['UNKNOWN_ERROR', 'TIMEOUT']);
  const badges = Object.fromEntries(
    res.body.data.options.map((o: { service_code: string; badges: string[] }) => [
      o.service_code,
      o.badges,
    ])
  );
  assert.deepEqual(badges, { ECO: ['CHEAPEST'], EXP: ['FASTEST'], STD: ['BALANCED'] });
  const otherCarrier = await account(s.id, 'GHTK');
  answers.set(otherCarrier, {
    kind: 'QUOTED',
    options: [{ service_code: 'ECO', total_fee_vnd: 10000, expires_at: null }],
  });
  const empty = await post(s.owner, { ...body, account_ids: [otherCarrier] }).expect(200);
  assert.deepEqual(empty.body.data.options[0].reliability, {
    metric: 'DELIVERY_SUCCESS_RATE',
    scope: 'SHOP_CARRIER',
    window_days: 30,
    delivered: 0,
    settled: 0,
    level: 'HIDDEN',
    rate: null,
  });
  const quoteOnly = await login(s.id, 'ACCOUNTANT', [cheap]);
  const denied = await post(quoteOnly).expect(200);
  assert.equal(denied.body.data.options.length, 1);
  await db.shopEntitlement.create({
    data: {
      merchant_id: s.id,
      capability_id: 'CARRIER_PERFORMANCE_READ',
      enabled: false,
      version: 1,
    },
  });
  const restricted = await post(s.owner, { ...body, account_ids: [cheap, fast] }).expect(200);
  assert.equal(restricted.body.data.options.length, 3);
  for (const option of [...restricted.body.data.options, ...denied.body.data.options]) {
    assert.deepEqual(option.reliability, {
      metric: 'DELIVERY_SUCCESS_RATE',
      scope: 'SHOP_CARRIER',
      window_days: 30,
      delivered: null,
      settled: null,
      rate: null,
      level: 'HIDDEN',
    });
  }
  assert.ok(!Number.isNaN(Date.parse(res.body.data.compared_at)));
  assert.deepEqual(res.body.data.history, {
    available: false,
    reason_code: 'PERFORMANCE_SOURCE_UNAVAILABLE',
  });
});

test('AC-SEL-01-06 tenant B cannot compare through tenant A accounts, even by naming them', async () => {
  const a = await shop(),
    b = await shop();
  const foreign = await account(a.id);
  answers.set(foreign, {
    kind: 'QUOTED',
    options: [{ service_code: 'STD', total_fee_vnd: 1000, expires_at: null }],
  });
  asked.length = 0;
  const res = await post(b.owner, { ...body, account_ids: [foreign] }).expect(200);
  assert.deepEqual([res.body.data.results, res.body.data.options], [[], []]);
  assert.ok(!asked.includes(foreign), 'no carrier is asked for a foreign account');
});

test('AC-SEL-01-07 session, permission and input gate the comparison before any carrier', async () => {
  const s = await shop();
  await account(s.id);
  asked.length = 0;
  const anonymous = await post(null).expect(401);
  assert.equal(anonymous.body.meta.correlation_id, anonymous.headers['x-correlation-id']);
  assert.equal(anonymous.body.data, undefined);
  const denied = await post(await login(s.id, 'WAREHOUSE')).expect(403);
  assert.equal(denied.body.error.code, 'FORBIDDEN');
  const invalid = await post(s.owner, { ...body, cod_amount_vnd: -1 }).expect(400);
  assert.deepEqual(
    invalid.body.error.fields.map((f: { field: string }) => f.field),
    ['cod_amount_vnd']
  );
  const malformed = await request(app.getHttpServer())
    .post(route)
    .set('Authorization', 'Bearer ' + s.owner)
    .set('Content-Type', 'application/json')
    .send('{"origin":')
    .expect(400);
  assert.equal(malformed.body.error.code, 'VALIDATION_ERROR');
  assert.deepEqual(asked, []);
});

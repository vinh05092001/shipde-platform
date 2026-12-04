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
import type { CarrierQuoteClient, CarrierQuoteOutcome } from './carrier-quote-client';

const tenants: string[] = [];
const route = '/api/v1/shipping-options/routing-decision';
const policyRoute = '/api/v1/shipping-options/routing-policy';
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
    throw new Error('[FAIL_CLOSED] Routing policy Supertests require a PostgreSQL DATABASE_URL.');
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

async function login(merchant_id: string, role: RoleEnum = 'OWNER') {
  const user = await db.user.create({
    data: {
      merchant_id,
      role,
      status: 'active',
      full_name: 'Routing policy test',
      email: randomUUID() + '@example.invalid',
      password_hash: 'unused',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: [],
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
  await db.merchant.create({ data: { id, name: 'Routing test', code: id } });
  return { id, owner: await login(id) };
}
async function account(merchant_id: string) {
  const row = await db.carrierAccount.create({
    data: {
      merchant_id,
      carrier_code: 'GHN',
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
function savePolicy(token: string, payload: unknown) {
  return request(app.getHttpServer())
    .post(policyRoute)
    .set('Authorization', 'Bearer ' + token)
    .send(payload as object);
}
function readPolicy(token: string) {
  return request(app.getHttpServer())
    .get(policyRoute)
    .set('Authorization', 'Bearer ' + token);
}
const quoted = (service_code: string, total_fee_vnd: number, days: number) => ({
  service_code,
  total_fee_vnd,
  expires_at: null,
  sla_days: { min_days: days, max_days: days },
});
const served = (o: { service_code: string } | null) => o?.service_code ?? null;

test('AC-SEL-03-15 an Owner enables a versioned policy that routes requests without a strategy', async () => {
  const s = await shop();
  const other = await shop();
  const [slow, fast] = [await account(s.id), await account(s.id)];
  answers.set(slow, { kind: 'QUOTED', options: [quoted('ECO', 20000, 5)] });
  answers.set(fast, { kind: 'QUOTED', options: [quoted('EXP', 50000, 1)] });

  // Default: disabled, so a request without a strategy is refused before any carrier is asked.
  asked.length = 0;
  const off = await post(s.owner).expect(409);
  assert.equal(off.body.error.code, 'AUTO_ROUTING_DISABLED');
  assert.deepEqual(asked, []);

  const saved = await savePolicy(s.owner, {
    expected_version: 0,
    enabled: true,
    strategy: 'FASTEST',
  }).expect(201);
  assert.deepEqual(
    [saved.body.data.version, saved.body.data.source, saved.body.data.enabled],
    [1, 'SHOP', true]
  );
  assert.equal(saved.headers['cache-control'], 'private, no-store');
  const audit = await db.auditLog.findMany({
    where: { merchant_id: s.id, action: 'routing_policy.version_saved' },
  });
  assert.equal(audit.length, 1);
  const stale = await savePolicy(s.owner, {
    expected_version: 0,
    enabled: false,
    strategy: 'CHEAPEST',
  }).expect(409);
  assert.equal(stale.body.error.code, 'CONFLICT');
  const ops = await login(s.id, 'OPS_CSKH');
  const forbidden = await savePolicy(ops, {
    expected_version: 1,
    enabled: false,
    strategy: 'CHEAPEST',
  });
  assert.equal(forbidden.status, 403);
  assert.equal((await readPolicy(ops).expect(200)).body.data.version, 1);

  const routed = (await post(s.owner).expect(200)).body.data.decision;
  assert.deepEqual(
    [routed.strategy, routed.policy, served(routed.selected), routed.weights.source],
    ['FASTEST', { source: 'SHOP', version: 1 }, 'EXP', 'DEFAULT']
  );
  const explicit = (await post(s.owner, { ...body, strategy: 'CHEAPEST' }).expect(200)).body.data;
  assert.deepEqual(
    [explicit.decision.policy, served(explicit.decision.selected)],
    [{ source: 'REQUEST', version: null }, 'ECO']
  );

  await savePolicy(s.owner, { expected_version: 1, enabled: false, strategy: 'FASTEST' }).expect(
    201
  );
  asked.length = 0;
  assert.equal((await post(s.owner).expect(409)).body.error.code, 'AUTO_ROUTING_DISABLED');
  assert.deepEqual(asked, []);

  const theirs = (await readPolicy(other.owner).expect(200)).body.data;
  assert.deepEqual([theirs.version, theirs.source, theirs.enabled], [0, 'DEFAULT', false]);
});

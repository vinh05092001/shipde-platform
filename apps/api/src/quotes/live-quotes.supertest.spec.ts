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
import type { QuoteAddressIds } from './quote-address';

const tenants: string[] = [];
const route = '/api/v1/shipping-options/live-quotes';
/** Accounts the stub was asked about, and how each answers; unknown accounts never settle. */
const asked: string[] = [];
const answers = new Map<string, CarrierQuoteOutcome>();
const observedAddress = new Map<string, QuoteAddressIds>();
const stub: CarrierQuoteClient = {
  quote: (account, _input, _signal, address) => {
    asked.push(account.id);
    observedAddress.set(account.id, address);
    const answer = answers.get(account.id);
    return answer ? Promise.resolve(answer) : new Promise(() => undefined);
  },
};
let app: INestApplication;
let db: PrismaService;

before(async () => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'
  // (CI copies .env.example and does not export DATABASE_URL). Never on CI=1 alone; else fail fast.
  const url =
    process.env.DATABASE_URL?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  if (!url || !URL.canParse(url))
    throw new Error('[FAIL_CLOSED] Quote Supertests require a valid DATABASE_URL.');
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
  }
});

async function login(merchant_id: string, role: RoleEnum = 'OWNER', accounts: string[] = []) {
  const user = await db.user.create({
    data: {
      merchant_id,
      role,
      status: 'active',
      full_name: 'Quote test',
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
  await db.merchant.create({ data: { id, name: 'Quote test', code: id } });
  return { id, owner: await login(id) };
}
async function account(merchant_id: string, status = 'ACTIVE') {
  const row = await db.carrierAccount.create({
    data: {
      merchant_id,
      carrier_code: 'GHN',
      label: randomUUID(),
      encrypted_credentials: randomUUID(),
      tier: 'L0_OBSERVE',
      status,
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
const ids = (res: request.Response) =>
  res.body.data.results.map((r: { carrier_account_id: string }) => r.carrier_account_id).sort();

test('AC-QTE-01-06 owner gets each ACTIVE account answer, a hung account times out alone', async () => {
  const s = await shop();
  const [ok, hung] = [await account(s.id), await account(s.id)];
  await account(s.id, 'TESTING');
  answers.set(ok, {
    kind: 'QUOTED',
    options: [{ service_code: 'STANDARD', total_fee_vnd: 32000, expires_at: null }],
  });
  const started = Date.now();
  const res = await post(s.owner).expect(200);
  assert.ok(Date.now() - started < 1000, 'the hung account cannot hold the response past budget');
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.deepEqual(ids(res), [ok, hung].sort());
  const byId = (id: string) =>
    res.body.data.results.find((r: { carrier_account_id: string }) => r.carrier_account_id === id);
  assert.equal(byId(ok).availability, 'AVAILABLE');
  assert.equal(byId(ok).options[0].total_fee_vnd, 32000);
  assert.deepEqual([byId(hung).availability, byId(hung).reason_code], ['UNKNOWN_ERROR', 'TIMEOUT']);
  assert.equal(res.body.data.truncated, false);
});

test('AC-QTE-01-07 tenant B cannot quote through tenant A accounts, even by naming them', async () => {
  const a = await shop(),
    b = await shop();
  const foreign = await account(a.id);
  asked.length = 0;
  const res = await post(b.owner, { ...body, account_ids: [foreign] }).expect(200);
  assert.deepEqual(res.body.data.results, []);
  assert.deepEqual(asked, [], 'no carrier is asked for a foreign account');
});

test('AC-QTE-01-08 session, permission and account scope gate the fan-out', async () => {
  const s = await shop();
  const [mine, other] = [await account(s.id), await account(s.id)];
  answers.set(mine, { kind: 'UNSUPPORTED', reason_code: 'ROUTE_NOT_SERVED' });
  const anonymous = await post(null).expect(401);
  assert.equal(anonymous.body.meta.correlation_id, anonymous.headers['x-correlation-id']);
  assert.equal(anonymous.body.data, undefined);
  for (const role of ['WAREHOUSE', 'PLATFORM_ADMIN'] as const) {
    const denied = await post(await login(s.id, role)).expect(403);
    assert.equal(denied.body.error.code, 'FORBIDDEN');
  }
  asked.length = 0;
  const unscoped = await post(await login(s.id, 'OPS_CSKH')).expect(200);
  assert.deepEqual(unscoped.body.data.results, [], 'an empty account scope denies every account');
  const scoped = await post(await login(s.id, 'OPS_CSKH', [mine])).expect(200);
  assert.deepEqual(ids(scoped), [mine]);
  assert.equal(scoped.body.data.results[0].availability, 'UNSUPPORTED');
  assert.ok(!asked.includes(other));
});

test('AC-QTE-01-09 invalid input is rejected before any carrier is asked', async () => {
  const s = await shop();
  await account(s.id);
  asked.length = 0;
  const res = await post(s.owner, { ...body, cod_amount_vnd: -1 }).expect(400);
  assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  assert.deepEqual(
    res.body.error.fields.map((f: { field: string }) => f.field),
    ['cod_amount_vnd']
  );
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.deepEqual(asked, []);
});

test('AC-QTE-02-11 normalized D2 live-quote options expose breakdown, VAT, SLA, window and real expiry over HTTP', async () => {
  const s = await shop();
  const [normId, badId] = [await account(s.id), await account(s.id)];
  answers.set(normId, {
    kind: 'QUOTED',
    options: [
      {
        service_code: 'GHN_STANDARD',
        fees: [
          { code: 'COD_FEE', amount_vnd: 5000 },
          { code: 'BASE_FREIGHT', amount_vnd: 25000 },
          { code: 'VAT', amount_vnd: 3000 },
        ],
        total_fee_vnd: 33000,
        sla_days: { min_days: 1, max_days: 2 },
        pickup_window: {
          start_at: '2026-12-06T14:00:00+07:00',
          end_at: '2026-12-06T18:00:00+07:00',
        },
      },
    ],
  });
  answers.set(badId, {
    kind: 'QUOTED',
    options: [
      {
        service_code: 'GHN_BROKEN',
        fees: [{ code: 'BASE_FREIGHT', amount_vnd: 10000 }],
        total_fee_vnd: 10001,
      },
    ],
  });

  const res = await post(s.owner).expect(200);
  const byId = (id: string) =>
    res.body.data.results.find((r: { carrier_account_id: string }) => r.carrier_account_id === id);

  const ok = byId(normId);
  assert.equal(ok.availability, 'AVAILABLE');
  assert.equal(ok.options[0].total_fee_vnd, 33000);
  assert.deepEqual(ok.options[0].sla_days, { min_days: 1, max_days: 2 });
  assert.deepEqual(
    ok.options[0].normalized.components.map((c: { code: string; amount_vnd: number }) => [
      c.code,
      c.amount_vnd,
    ]),
    [
      ['BASE_FREIGHT', 25000],
      ['COD_FEE', 5000],
      ['VAT', 3000],
    ]
  );
  assert.equal(ok.options[0].normalized.subtotal_excl_vat_vnd, 30000);
  assert.deepEqual(ok.options[0].normalized.vat, { state: 'SEPARATE', amount_vnd: 3000 });
  assert.equal(ok.options[0].normalized.expiry_source, 'PLATFORM_POLICY');
  assert.equal(ok.options[0].normalized.state, 'AVAILABLE');
  assert.equal(ok.options[0].expires_at, ok.options[0].normalized.expires_at);

  const bad = byId(badId);
  assert.deepEqual(
    [bad.availability, bad.reason_code, bad.options],
    ['UNKNOWN_ERROR', 'INVALID_RESPONSE', []]
  );
});

test('HTTP accepts null district and resolves official two-tier names without exposing street text', async () => {
  const s = await shop();
  const id = await account(s.id);
  const version = randomUUID();
  const previous = await db.$transaction(async (tx) => {
    const active = await tx.addressReferenceVersion.findFirst({
      where: { status: 'ACTIVE' },
      select: { id: true },
    });
    if (active)
      await tx.addressReferenceVersion.update({
        where: { id: active.id },
        data: { status: 'INACTIVE' },
      });
    await tx.addressReferenceVersion.create({
      data: {
        id: version,
        label: version,
        source: 'synthetic',
        dataset_version: 'fixture',
        sha256: createHash('sha256').update(version).digest('hex'),
        province_count: 2,
        district_count: 0,
        ward_count: 2,
        status: 'ACTIVE',
        activated_at: new Date(),
        imported_by: 'quote-fixture',
      },
    });
    await tx.addressReferenceUnit.createMany({
      data: [
        {
          code: '79',
          level: 'PROVINCE',
          unit_type: 'Thành phố',
          name: 'Hồ Chí Minh',
          parent_code: null,
        },
        { code: '26734', level: 'WARD', unit_type: 'Phường', name: 'Sài Gòn', parent_code: '79' },
        {
          code: '01',
          level: 'PROVINCE',
          unit_type: 'Thành phố',
          name: 'Hà Nội',
          parent_code: null,
        },
        { code: '00001', level: 'WARD', unit_type: 'Phường', name: 'Ba Đình', parent_code: '01' },
      ].map((unit) => ({ ...unit, version_id: version, aliases: [] })),
    });
    return active?.id;
  });
  try {
    answers.set(id, {
      kind: 'QUOTED',
      options: [{ service_code: 'STANDARD', total_fee_vnd: 70400, expires_at: null }],
    });
    const response = await post(s.owner, {
      ...body,
      origin: { ...body.origin, district_code: null, street_line: '12 Đường Mẫu' },
      destination: { ...body.destination, district_code: null },
    }).expect(200);
    assert.equal(response.body.data.results[0].options[0].total_fee_vnd, 70400);
    assert.deepEqual(observedAddress.get(id)?.ghnAddressV2, {
      origin: '12 Đường Mẫu, Phường Sài Gòn, Hồ Chí Minh',
      destination: 'Phường Ba Đình, Hà Nội',
    });
    assert.ok(!response.text.includes('12 Đường Mẫu'));
  } finally {
    observedAddress.delete(id);
    answers.delete(id);
    await db.$transaction(async (tx) => {
      await tx.addressReferenceUnit.deleteMany({ where: { version_id: version } });
      await tx.addressReferenceVersion.delete({ where: { id: version } });
      if (previous)
        await tx.addressReferenceVersion.update({
          where: { id: previous },
          data: { status: 'ACTIVE' },
        });
    });
  }
});

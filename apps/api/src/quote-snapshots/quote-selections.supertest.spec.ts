import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Prisma, type RoleEnum } from '@prisma/client';
import { GHN_STAGING } from '@shipde/config';
import request from 'supertest';
import {
  CARRIER_CREATE_GATEWAY,
  type CarrierCreateGateway,
} from '../shipment-create/carrier-create-gateway';
import {
  CARRIER_ADDRESS_READER,
  type CarrierAddressReader,
} from '../carrier-address-mapping/carrier-address-gate';
import { everyCodeMapped } from '../carrier-address-mapping/carrier-address-gate.unit-support';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { GhnClient } from '../ghn/ghn-client';
import { GhtkClient } from '../ghtk/ghtk-client';
import type { PrismaService } from '../prisma/prisma.service';
import { quoteAddresses } from '../quotes/quote-address';
import {
  assertDraftBooking,
  bookingCarrier,
  prepareGhtkDraftBooking,
} from './draft-booking.fixture.test';
import { GhnQuoteCapture } from './ghn-capture';
import { GhtkQuoteCapture } from './ghtk-capture';
import type { QuoteCaptureClient } from './quote-capture-client';
import { REQUEST_BODY, RESPONSE_BODY, option } from './quote-snapshot.fixtures';

const carrier = bookingCarrier();
const ghtkFeeBody =
  '{ "success":true, "id":9007199254740993, "fee":{"delivery":true,"fee":23000,"insurance_fee":1200} }';
const ghtkFeeTransports: Array<string | null> = [];
const ghtkOrders: Record<string, unknown>[] = [];
let remapGhtkDestination = false;
const ghtk = new GhtkClient(
  undefined,
  randomUUID(),
  async () => ({ token: randomUUID(), shopId: '' }),
  async (url, init) => {
    const path = new URL(url);
    if (path.pathname === '/services/shipment/fee') {
      ghtkFeeTransports.push(path.searchParams.get('transport'));
      return new Response(ghtkFeeBody);
    }
    assert.equal(path.pathname, '/services/shipment/order');
    assert.equal(init.method, 'POST');
    ghtkOrders.push(JSON.parse(String(init.body)).order);
    return Response.json({ success: true, order: { label: 'GHTKFIXTURE' } });
  }
);
const bookingGateway: CarrierCreateGateway = {
  environment: carrier.gateway.environment,
  supportsCreate: (code) => code === 'GHTK' || carrier.gateway.supportsCreate(code),
  supportsLookup: carrier.gateway.supportsLookup,
  lookup: (r) => carrier.gateway.lookup(r),
  create: (r) => (r.carrier_code === 'GHTK' ? ghtk.create(r) : carrier.gateway.create(r)),
};
const mapped: CarrierAddressReader = async (tx, query) => {
  const r = await everyCodeMapped(tx, query);
  if (query.carrierCode === 'GHTK') {
    if (remapGhtkDestination && query.province === '01' && r.ward)
      return { ...r, ward: { ...r.ward, carrier_identifier: 'Remapped ward' } };
    return r;
  }
  if (query.province === '79')
    return {
      ...r,
      province: { canonical_code: query.province, carrier_identifier: '1' },
      district: query.district
        ? { canonical_code: query.district, carrier_identifier: '1442' }
        : null,
      ward: { canonical_code: query.ward!, carrier_identifier: query.district ? '007' : '42' },
    };
  return { ...r, district: { canonical_code: query.district!, carrier_identifier: '2' } };
};

// FEAT-QTE-03 A2 over HTTP against PostgreSQL: AC-QTE-03-13.
const PURGE = `SELECT set_config('shipde.quote_snapshot_purge', 'on', true)`;
const tenants: string[] = [];
const releases: string[] = [];
const asked: string[] = [];
const captureOverrides = new Map<string, QuoteCaptureClient>();
const capture = new GhnQuoteCapture(carrier.client, (account, request, pickupSource) =>
  db.$transaction(
    async (tx) =>
      (await quoteAddresses(mapped, tx, [account], request, new Date(), pickupSource)).get(
        account.carrier_code
      ),
    { isolationLevel: 'RepeatableRead' }
  )
);
const ghtkCapture = new GhtkQuoteCapture(ghtk, (account, request) =>
  db.$transaction(async (tx) =>
    (await quoteAddresses(mapped, tx, [account], request, new Date())).get('GHTK')
  )
);
const stub: QuoteCaptureClient = {
  capture: async (account, request, service, signal, pickupSource) => {
    asked.push(account.id);
    const adapter = captureOverrides.get(account.id);
    if (adapter) return adapter.capture(account, request, service, signal, pickupSource);
    if (account.carrier_code === 'GHTK')
      return ghtkCapture.capture(account, request, service, signal);
    if (service === 'GHN_23')
      return capture.capture(account, request, service, signal, pickupSource);
    return {
      kind: 'QUOTED',
      exchange: {
        request_body: REQUEST_BODY,
        response_body: RESPONSE_BODY,
        adapter_version: 'ghn-adapter@1.4.0',
        received_at_ms: Date.now() - 1000,
      },
      leadtime: {
        request_body: '{"service_id":23}',
        response_body: '{ "data": { "leadtime":1893456000 } }',
        adapter_version: 'fixture',
        received_at_ms: Date.now() - 500,
      },
      option: option({
        service_code: service,
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      }),
    };
  },
};
let app: INestApplication;
let db: PrismaService;

before(async () => {
  const url =
    process.env.DATABASE_URL?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  if (!url || !URL.canParse(url))
    throw new Error('[FAIL_CLOSED] Quote selection Supertests require a valid DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { QUOTE_CAPTURE_CLIENT } = await import('./quote-capture-client.js');
  const { applyBodyParsers } = await import('../body-parsers.js');
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CARRIER_CREATE_GATEWAY)
    .useValue(bookingGateway)
    .overrideProvider(CARRIER_ADDRESS_READER)
    .useValue(mapped)
    .overrideProvider(QUOTE_CAPTURE_CLIENT)
    .useValue(stub)
    .compile();
  const express = module.createNestApplication<NestExpressApplication>();
  applyBodyParsers(express, 5 * 1024 * 1024);
  app = express;
  app.useLogger(false);
  await app.init();
  await app.get(RbacService).ensurePlatformSeed();
  db = app.get(PrismaService);
});

after(async () => {
  try {
    if (db) {
      await db.$transaction(async (tx) => {
        await tx.$queryRaw(Prisma.raw(PURGE));
        await tx.shipmentCreateCommand.deleteMany({ where: { merchant_id: { in: tenants } } });
        await tx.quoteSnapshot.deleteMany({ where: { merchant_id: { in: tenants } } });
      });
      await db.merchant.deleteMany({ where: { id: { in: tenants } } });
      await db.addressReferenceVersion.deleteMany({ where: { id: { in: releases } } });
    }
  } finally {
    await app?.close();
  }
});

async function login(merchant_id: string, role: RoleEnum = 'OWNER', warehouses = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id,
      role,
      status: 'active',
      full_name: 'Quote selection test',
      email: `${randomUUID()}@example.invalid`,
      password_hash: 'unused',
      store_scopes: ['*'],
      warehouse_scopes: warehouses,
      carrier_account_scopes: ['*'],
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

async function shop(carrier_code: 'GHN' | 'GHTK' = 'GHN') {
  const id = randomUUID();
  tenants.push(id);
  await db.merchant.create({ data: { id, name: 'Quote selection test', code: id } });
  const order = await db.order.create({
    data: {
      merchant_id: id,
      warehouse_id: 'WH-A',
      source_type: 'manual',
      order_code: `QTE03A2-${randomUUID()}`,
      created_at: new Date(),
      recipient_name: 'Fixture',
      recipient_phone: '0900000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
    },
  });
  const account = await db.carrierAccount.create({
    data: {
      merchant_id: id,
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
  return { id, order: order.id, account: account.id, owner: await login(id) };
}

const bookingScenarios = {
  first: 'expiry during GHN availability on first claim releases the order',
  reclaim:
    'confirmed not-found after the window looks up first and handles expiry during availability',
  found: 'a found booking wins after quote expiry',
  unknown: 'an unknown lookup holds the order after quote expiry',
  'within-window': 'not-found within the window holds the order after quote expiry',
  expired: 'confirmed not-found after expiry releases the order without preflight',
  districtless:
    'a districtless warehouse pinned to an older release books with the names sent to GHN',
} as const;
for (const scenario of Object.keys(bookingScenarios) as (keyof typeof bookingScenarios)[]) {
  test(bookingScenarios[scenario], async () => {
    await assertDraftBooking(app, db, await shop(), carrier.calls, releases, scenario);
  });
}

const selection = (account: string) => ({
  carrier_account_id: account,
  service_code: 'GHN_STANDARD',
  total_fee_vnd: 70400,
  origin: { province_code: '79', district_code: '760', ward_code: '26734' },
  destination: { province_code: '01', district_code: '001', ward_code: '00001' },
  parcel: { weight_gram: 1200, declared_value_vnd: 250000 },
  cod_amount_vnd: 250000,
});

function choose(token: string | null, order: string, payload: unknown, key: string = randomUUID()) {
  const req = request(app.getHttpServer()).post(`/api/v1/orders/${order}/quote-snapshots`);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return req.set('Idempotency-Key', key).send(payload as object);
}

function read(token: string, id: string) {
  return request(app.getHttpServer())
    .get(`/api/v1/quote-snapshots/${id}`)
    .set('Authorization', `Bearer ${token}`);
}

for (const [service, transport] of [
  ['GHTK_ROAD', 'road'],
  ['GHTK_FLY', 'fly'],
  ['GHTK_STANDARD', null],
] as const) {
  test(`${service} booking sends the same transport as confirmation`, async () => {
    const beforeQuote = ghtkFeeTransports.length;
    const beforeCreate = ghtkOrders.length;
    const { book, evidence } = await prepareGhtkDraftBooking(
      app,
      db,
      await shop('GHTK'),
      releases,
      service,
      24200
    );
    assert.equal((await book().expect(200)).body.data.status, 'CREATED');
    assert.deepEqual(ghtkFeeTransports.slice(beforeQuote), [transport]);
    assert.equal(ghtkOrders.length, beforeCreate + 1);
    const order = ghtkOrders[beforeCreate];
    if (transport === null) assert.equal(Object.hasOwn(order, 'transport'), false);
    else assert.equal(order.transport, transport);
    assert.equal(evidence.response_body, ghtkFeeBody);
    const fee = new URLSearchParams(JSON.parse(evidence.request_body).query);
    assert.equal(fee.get('pick_address'), order.pick_address);
    assert.equal(fee.get('address'), order.address);
  });
}

test('GHTK refuses a destination ward remapped after confirmation without sending create', async () => {
  const beforeCreate = ghtkOrders.length;
  const { book } = await prepareGhtkDraftBooking(
    app,
    db,
    await shop('GHTK'),
    releases,
    'GHTK_ROAD',
    24200
  );
  remapGhtkDestination = true;
  try {
    const result = (await book().expect(200)).body.data;
    assert.equal(result.status, 'CREATE_FAILED');
    assert.equal(result.failure_code, 'QUOTE_ROUTE_UNSUPPORTED');
    assert.equal(result.next_action, 'CREATE_NEW_DRAFT');
    assert.equal(ghtkOrders.length, beforeCreate);
  } finally {
    remapGhtkDestination = false;
  }
});

for (const status of [200, 401, 403]) {
  for (const [encoding, encode] of [
    ['plain', (value: string) => value],
    [
      'nested percent',
      (value: string) => '%25' + value.charCodeAt(0).toString(16) + value.slice(1),
    ],
    ['JSON escape', (value: string) => '\\u00' + value.charCodeAt(0).toString(16) + value.slice(1)],
    ['decoding limit', () => '\\u005cu005cu005cu005cu005cu004a'],
  ] as const) {
    test(`GHTK refusal HTTP ${status} suppresses ${encoding} in error and field messages`, async () => {
      const s = await shop('GHTK');
      const token = randomUUID().replace(/[\d-]/g, 'a');
      const source = randomUUID().replace(/[\d-]/g, 'b');
      const message = 'Carrier refused ' + encode(token);
      const reason = 'Route refused ' + encode(source);
      const codes = {
        province: 'Fixture',
        district: 'Fixture',
        ward: 'Fixture',
        mapping_version: 'test',
      };
      captureOverrides.set(
        s.account,
        new GhtkQuoteCapture(
          new GhtkClient(
            undefined,
            ` ${source} `,
            async () => ({ token: ` \t${token}\t `, shopId: '' }),
            async (_url, init) => {
              const headers = new Headers(init.headers);
              assert.ok(
                headers.get('Token') === token && headers.get('X-Client-Source') === source
              );
              return Response.json(
                status === 200
                  ? { success: true, message, fee: { delivery: false, reason } }
                  : { success: false, message: status === 401 ? message : reason },
                { status }
              );
            }
          ),
          async () => ({ ids: { origin: codes, destination: codes } })
        )
      );
      const res = await choose(s.owner, s.order, {
        ...selection(s.account),
        service_code: 'GHTK_ROAD',
      }).expect(422);
      const { error } = res.body;
      assert.equal(error.code, 'QUOTE_UNAVAILABLE');
      assert.equal(error.fields.length, 1);
      assert.equal(
        error.fields[0].code,
        status === 200 ? 'ROUTE_NOT_SERVED' : 'CARRIER_AUTH_REQUIRED'
      );
      const generic =
        status === 200 ? 'Hãng không báo giá dịch vụ này' : 'Hãy kiểm tra kết nối tài khoản hãng.';
      assert.ok(error.message === generic);
      assert.ok(error.fields[0].message === generic);
      assert.equal(await db.quoteSnapshot.count({ where: { merchant_id: s.id } }), 0);
    });
  }
}

for (const source of ['GHN', 'GHTK'] as const) {
  test(`${source} requires confirmation of any changed carrier total before recording`, async () => {
    const s = await shop(source);
    const credentials = async () => ({ token: randomUUID(), shopId: '123' });
    const service_code = source === 'GHN' ? 'GHN_22' : 'GHTK_ROAD';
    const codes =
      source === 'GHN'
        ? { province: '1', district: '2', ward: '03' }
        : { province: 'Hà Nội', district: 'Ba Đình', ward: 'Kim Mã' };
    const endpoint = { ...codes, mapping_version: 'fixture' };
    const addresses = async () => ({ ids: { origin: endpoint, destination: endpoint } });
    const total = 27200;
    captureOverrides.set(
      s.account,
      source === 'GHN'
        ? new GhnQuoteCapture(
            new GhnClient(GHN_STAGING, credentials, async (url) =>
              Response.json({
                code: 200,
                data: url.endsWith('/fee')
                  ? { service_fee: total, total }
                  : { leadtime: 1893456000 },
              })
            ),
            addresses
          )
        : new GhtkQuoteCapture(
            new GhtkClient(undefined, randomUUID(), credentials, async () =>
              Response.json({
                success: true,
                fee: { delivery: true, fee: total - 1200, insurance_fee: 1200 },
              })
            ),
            addresses
          )
    );
    const fields = { ...selection(s.account), service_code };
    const started = Date.now();
    const changed = await choose(s.owner, s.order, {
      ...fields,
      total_fee_vnd: source === 'GHN' ? 24200 : total + 1,
    }).expect(409);
    assert.equal(changed.body.error.code, 'QUOTE_CHANGED');
    const { fetched_at, ...quote } = changed.body.error.quote;
    assert.ok(Date.parse(fetched_at) >= started && Date.parse(fetched_at) <= Date.now());
    assert.deepEqual(quote, {
      source,
      service_code,
      total_fee_vnd: total,
      fees:
        source === 'GHN'
          ? [{ code: 'BASE_FREIGHT', amount_vnd: total }]
          : [
              { code: 'BASE_FREIGHT', amount_vnd: total - 1200 },
              { code: 'INSURANCE_FEE', amount_vnd: 1200 },
            ],
    });
    const where = { merchant_id: s.id };
    assert.equal(await db.quoteSnapshot.count({ where }), 0);
    const confirmed = await choose(s.owner, s.order, { ...fields, total_fee_vnd: total }).expect(
      201
    );
    assert.equal(confirmed.body.data.total_payable_vnd, total);
    assert.equal(await db.quoteSnapshot.count({ where }), 1);
    assert.equal(asked.filter((account) => account === s.account).length, 2);
  });
}

test('AC-QTE-03-13 session, transport and undecodable ids answer canonically', async () => {
  const s = await shop();
  const anonymous = await choose(null, s.order, selection(s.account)).expect(401);
  assert.equal(anonymous.body.meta.correlation_id, anonymous.headers['x-correlation-id']);
  const malformed = await request(app.getHttpServer())
    .post(`/api/v1/orders/${s.order}/quote-snapshots`)
    .set('Authorization', `Bearer ${s.owner}`)
    .set('Idempotency-Key', 'k-malformed')
    .set('Content-Type', 'application/json')
    .send('{"carrier_account_id":')
    .expect(400);
  assert.equal(malformed.body.error.code, 'VALIDATION_ERROR');
  await choose(s.owner, '%FF', selection(s.account)).expect(404);
  const bad = await read(s.owner, '%FF').expect(404);
  assert.equal(bad.body.error.code, 'RESOURCE_NOT_FOUND');
});

test('AC-QTE-03-13 an operator chooses a price, replays it and reads it back verified', async () => {
  const s = await shop();
  const operator = await login(s.id, 'OPS_CSKH');
  asked.length = 0;
  const created = await choose(operator, s.order, selection(s.account), 'pick-A2-1').expect(201);
  const snap = created.body.data;
  assert.deepEqual([snap.order_id, snap.carrier_account_id], [s.order, s.account]);
  assert.equal(snap.total_payable_vnd, 70400);
  assert.equal(snap.integrity, 'VERIFIED');
  assert.equal(created.headers['cache-control'], 'private, no-store');
  const again = await choose(operator, s.order, selection(s.account), 'pick-A2-1').expect(200);
  assert.equal(again.body.data.id, snap.id);
  assert.deepEqual(asked, [s.account], 'the replay did not ask the carrier');
  const conflict = await choose(
    operator,
    s.order,
    { ...selection(s.account), service_code: 'GHN_FAST' },
    'pick-A2-1'
  ).expect(409);
  assert.equal(conflict.body.error.code, 'IDEMPOTENCY_CONFLICT');
  const back = await read(operator, snap.id).expect(200);
  assert.deepEqual([back.body.data.id, back.body.data.integrity], [snap.id, 'VERIFIED']);
  assert.equal(back.body.data.request.sha256, snap.request.sha256);
  assert.equal(await db.quoteSnapshot.count({ where: { merchant_id: s.id } }), 1);
});

test('AC-QTE-03-13 another shop, an out-of-scope operator and a view-only role are refused', async () => {
  const a = await shop();
  const b = await shop();
  asked.length = 0;
  const foreign = await choose(b.owner, a.order, selection(b.account)).expect(404);
  assert.deepEqual(
    foreign.body.error.fields.map((f: { field: string }) => f.field),
    ['id']
  );
  await choose(b.owner, b.order, selection(a.account)).expect(404);
  const outside = await login(a.id, 'OPS_CSKH', ['WH-NONE']);
  await choose(outside, a.order, selection(a.account)).expect(404);
  const accountant = await login(a.id, 'ACCOUNTANT');
  await choose(accountant, a.order, selection(a.account)).expect(403);
  assert.deepEqual(asked, [], 'no refused selection reaches the carrier');
  assert.equal(await db.quoteSnapshot.count({ where: { merchant_id: { in: [a.id, b.id] } } }), 0);
  const mine = await choose(a.owner, a.order, selection(a.account)).expect(201);
  await read(b.owner, mine.body.data.id).expect(404);
});

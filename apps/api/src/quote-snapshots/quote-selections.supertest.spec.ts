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
import { assertDraftBooking } from './draft-booking.fixture.test';
import {
  CARRIER_CREATE_GATEWAY,
  type CarrierCreateRequest,
} from '../shipment-create/carrier-create-gateway';
import { CARRIER_ADDRESS_READER } from '../carrier-address-mapping/carrier-address-gate';
import { everyCodeMapped } from '../carrier-address-mapping/carrier-address-gate.unit-support';
const bookings: CarrierCreateRequest[] = [];
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { GhnClient } from '../ghn/ghn-client';
import { GhtkClient } from '../ghtk/ghtk-client';
import type { PrismaService } from '../prisma/prisma.service';
import { GhnQuoteCapture } from './ghn-capture';
import { GhtkQuoteCapture } from './ghtk-capture';
import type { QuoteCaptureClient } from './quote-capture-client';
import { REQUEST_BODY, RESPONSE_BODY, option } from './quote-snapshot.fixtures';

// FEAT-QTE-03 A2 over HTTP against PostgreSQL: AC-QTE-03-13.
const PURGE = `SELECT set_config('shipde.quote_snapshot_purge', 'on', true)`;
const tenants: string[] = [];
const asked: string[] = [];
const driftCaptures = new Map<string, QuoteCaptureClient>();
const stub: QuoteCaptureClient = {
  capture: async (account, input, service, signal) => {
    asked.push(account.id);
    const adapter = driftCaptures.get(account.id);
    if (adapter) return adapter.capture(account, input, service, signal);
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
    .useValue({
      supportsCreate: () => true,
      create: async (r: CarrierCreateRequest) => {
        bookings.push(r);
        return { kind: 'SUCCEEDED', waybill_code: 'QTE03BOOKED' };
      },
    })
    .overrideProvider(CARRIER_ADDRESS_READER)
    .useValue(everyCodeMapped)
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

test('draft confirmation captures fresh evidence and create pins its exact account and service', async () => {
  const s = await shop();
  await assertDraftBooking(app, db, s, bookings);
});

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
    driftCaptures.set(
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

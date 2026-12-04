import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { CarrierCodeEnum, RoleEnum } from '@prisma/client';
import type { ExceptionWorkboxResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

// FEAT-EXC-02 Slice A2 (D12, D13) over HTTP + PostgreSQL. Failed attempts use the GHN golden
// crosswalk published by FEAT-TRK-03 A2 (`delivery_fail` -> DELIVERY_FAILED from 0001-01-01).
const shop = randomUUID();
const HOUR = 3600 * 1000;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let ownerId: string;
const cases: Record<string, string> = {};

async function session(role: RoleEnum) {
  const user = await db.user.create({
    data: {
      merchant_id: shop,
      full_name: 'Exception A2 fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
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
  return { token, userId: user.id };
}

type CaseSpec = {
  carrier?: CarrierCodeEnum;
  ref?: string | null;
  deadlineHours?: number;
  ageHours?: number;
  cod?: number;
  owner?: string | null;
  events?: string[];
};

async function exceptionCase(key: string, spec: CaseSpec) {
  const carrier = spec.carrier ?? 'GHN';
  const account = await db.carrierAccount.create({
    data: { merchant_id: shop, carrier_code: carrier, label: key, encrypted_credentials: 'x' },
  });
  const order = await db.order.create({
    data: {
      merchant_id: shop,
      order_code: `${key}-${randomUUID()}`,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: new Date(),
    },
  });
  const tracking_code = `EXA${randomUUID().replaceAll('-', '').toUpperCase()}`;
  const shipment = await db.shipment.create({
    data: {
      merchant_id: shop,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: carrier,
      carrier_account_id: account.id,
      tracking_code,
      warehouse_id: spec.ref ?? null,
      cod_amount: BigInt(spec.cod ?? 0),
    },
  });
  await db.shipmentEvent.createMany({
    data: (spec.events ?? []).map((raw_status, n) => ({
      shipment_id: shipment.id,
      raw_status,
      normalized_status: 'IN_TRANSIT' as const,
      occurred_at: new Date(Date.now() - (n + 1) * HOUR),
      source: 'WEBHOOK',
    })),
  });
  const row = await db.exceptionCase.create({
    data: {
      merchant_id: shop,
      shipment_id: shipment.id,
      tracking_code,
      warehouse_id: spec.ref ?? null,
      assigned_to: spec.owner ?? null,
      exception_type: 'DELIVERY_FAIL',
      deadline_at: new Date(Date.now() + (spec.deadlineHours ?? 48) * HOUR),
      created_at: new Date(Date.now() - (spec.ageHours ?? 1) * HOUR),
    },
  });
  cases[key] = row.id;
}

const list = (query: string) =>
  request(app.getHttpServer())
    .get(`/api/v1/exceptions${query}`)
    .set('x-correlation-id', randomUUID())
    .set('Authorization', `Bearer ${owner}`);
const ids = (res: request.Response) =>
  [...(res.body as ExceptionWorkboxResponse).data.map((item) => item.id)].sort();
const only = (...keys: string[]) => keys.map((key) => cases[key]).sort();

before(async () => {
  // Same database rule as exceptions.supertest.spec.ts: DATABASE_URL, else the CI runner's own.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  if (!url || !URL.canParse(url) || !/^postgres(?:ql)?:$/.test(new URL(url).protocol))
    throw new Error('[FAIL_CLOSED] Exception workbox A2 Supertests require a PostgreSQL URL.');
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
  await db.merchant.create({ data: { id: shop, code: shop, name: 'Exception A2 shop' } });
  const code = `WH-A2-${shop.slice(0, 8)}`;
  const wh = await db.warehouse.create({
    data: {
      merchant_id: shop,
      code,
      name: code,
      contact_name: 'Fixture',
      contact_phone: '0',
      address_line: 'Fixture',
      district: 'Fixture',
      city: 'Fixture',
      address_json: {},
    },
  });
  ({ token: owner, userId: ownerId } = await session('OWNER'));
  await exceptionCase('twice', { events: ['delivery_fail', 'delivering', 'delivery_fail'] });
  await exceptionCase('unmapped', { events: ['Delivery_Fail', 'mystery-status'], cod: 900000 });
  await exceptionCase('jt', { carrier: 'JT', events: ['delivery_fail'], ref: wh.id });
  await exceptionCase('byCode', { ref: code, owner: ownerId, deadlineHours: -1, ageHours: 30 });
  await exceptionCase('soon', { deadlineHours: 2, cod: 50000, events: ['delivery_fail'] });
});

after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: shop } });
  } finally {
    await app?.close();
  }
});

test('AC-EXC-02-10 failed attempts count only DELIVERY_FAILED events of the version in force', async () => {
  const res = await list('?page_size=200');
  assert.equal(res.status, 200);
  const attempts = Object.fromEntries(
    (res.body as ExceptionWorkboxResponse).data.map((item) => [item.id, item.failed_attempts])
  );
  assert.equal(attempts[cases.twice], 2);
  // A case variant and an unknown status are unmapped; JT has no published version.
  assert.equal(attempts[cases.unmapped], 0);
  assert.equal(attempts[cases.jt], 0);
  assert.equal(attempts[cases.soon], 1);
  assert.deepEqual(ids(await list('?min_attempts=2')), only('twice'));
  assert.deepEqual(ids(await list('?min_attempts=1&max_attempts=1')), only('soon'));
  assert.deepEqual(ids(await list('?max_attempts=0')), only('unmapped', 'jt', 'byCode'));
});

test('AC-EXC-02-09 carrier, warehouse, owner, due state, age and COD filters narrow the list', async () => {
  assert.deepEqual(ids(await list('?carrier_code=JT')), only('jt'));
  const wh = (await db.exceptionCase.findUniqueOrThrow({ where: { id: cases.jt } })).warehouse_id;
  // The row id matches cases stored by id and by the row's code.
  assert.deepEqual(ids(await list(`?warehouse_id=${wh}`)), only('jt', 'byCode'));
  assert.deepEqual(ids(await list(`?assigned_to=${ownerId}`)), only('byCode'));
  assert.equal(ids(await list('?assigned_to=UNASSIGNED')).length, 4);
  assert.deepEqual(ids(await list('?due_state=OVERDUE')), only('byCode'));
  assert.deepEqual(ids(await list('?due_state=DUE_SOON')), only('soon'));
  assert.deepEqual(ids(await list('?min_age_hours=24')), only('byCode'));
  assert.deepEqual(ids(await list('?cod_min=50000&cod_max=900000')), only('unmapped', 'soon'));
  const bad = await list('?cod_min=10&cod_max=9');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.fields[0].field, 'cod_max');
  assert.equal(bad.headers['cache-control'], 'private, no-store');
});

import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { WaybillMatchResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
/** Per-run unique codes: tracking and order codes are unique per shop, never across shops. */
const run = randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase();
const code = (name: string) => `${name}${run}`;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let accountant: string;
let warehouseUser: string;
let otherOwner: string;
const accounts: Record<string, string> = {};
const shipments: Record<string, string> = {};

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Matching fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes,
      carrier_account_scopes: ['*'],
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

async function warehouse(merchant: string, name: string) {
  const row = await db.warehouse.create({
    data: {
      merchant_id: merchant,
      code: `${name}-${run}`,
      name,
      contact_name: 'Fixture',
      contact_phone: '0',
      address_line: 'Fixture',
      district: 'Fixture',
      city: 'Fixture',
      address_json: {},
    },
  });
  return row.id;
}

async function account(merchant: string, key: string, warehouse_id: string) {
  const row = await db.carrierAccount.create({
    data: {
      merchant_id: merchant,
      carrier_code: 'GHN',
      label: `${key}-${run}`,
      encrypted_credentials: 'x',
      warehouse_id,
    },
  });
  accounts[key] = row.id;
}

async function order(merchant: string, orderCode: string) {
  const row = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: orderCode,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: new Date(),
    },
  });
  return { id: row.id, code: orderCode };
}

/** One shipment of `from`; several shipments of one order share its order code. */
async function shipment(
  key: string,
  from: { id: string; code: string },
  acc: string,
  tracking: string,
  wh: string,
  merchant = shop
) {
  const row = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: from.id,
      order_code: from.code,
      carrier_code: 'GHN',
      carrier_account_id: accounts[acc],
      tracking_code: tracking,
      warehouse_id: wh,
      current_status: 'DELIVERED',
    },
  });
  shipments[key] = row.id;
}

const match = (token: string, query: string) =>
  request(app.getHttpServer())
    .get(`/api/v1/waybill-matches?${query}`)
    .set('x-correlation-id', randomUUID())
    .set('Authorization', `Bearer ${token}`);
/** A statement line whose waybill is unknown, with the given source order id. */
const q = (acc: string, sourceOrderId?: string, waybill = code('MISS')) =>
  `carrier_account_id=${accounts[acc]}&waybill=${waybill}` +
  (sourceOrderId === undefined ? '' : `&source_order_id=${encodeURIComponent(sourceOrderId)}`);
const data = (res: request.Response) => {
  assert.equal(res.status, 200, res.text);
  return (res.body as WaybillMatchResponse).data;
};

function denied(res: request.Response, status: number, errorCode: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, errorCode);
  assert.equal(res.body.data, undefined);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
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
    !url ||
    !parsed ||
    !/^postgres(?:ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Source order matching Supertests require a PostgreSQL URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Source order matching shop' })),
  });
  const granted = await warehouse(shop, 'WH-A');
  const hidden = await warehouse(shop, 'WH-B');
  const foreignWh = await warehouse(other, 'WH-F');
  owner = await session(shop, 'OWNER');
  // ACCOUNTANT holds reconciliation:run_review_audit; this one is granted the first warehouse only.
  accountant = await session(shop, 'ACCOUNTANT', [granted]);
  warehouseUser = await session(shop, 'WAREHOUSE');
  otherOwner = await session(other, 'OWNER');
  await account(shop, 'main', granted);
  await account(shop, 'second', granted);
  await account(other, 'foreign', foreignWh);
  await shipment('solo', await order(shop, code('ORD-solo')), 'main', code('SOLO'), granted);
  // The same order code in another shop is never a candidate.
  const foreignOrder = await order(other, code('ORD-solo'));
  await shipment('foreign', foreignOrder, 'foreign', code('SOLO'), foreignWh, other);
  // One order shipped twice on the account: two candidates.
  const twice = await order(shop, code('ORD-twice'));
  await shipment('twiceA', twice, 'main', code('TW1'), granted);
  await shipment('twiceB', twice, 'main', code('TW2'), granted);
  // An order shipped on the other account of the shop only.
  await shipment('elsewhere', await order(shop, code('ORD-else')), 'second', code('EL'), granted);
  await shipment('hidden', await order(shop, code('ORD-hid')), 'main', code('HID'), hidden);
  // Two shipments whose waybills normalize alike: the primary rule is AMBIGUOUS.
  await shipment('ambA', await order(shop, code('ORD-amb')), 'main', code('AMB'), granted);
  await shipment('ambB', await order(shop, code('ORD-amb2')), 'main', ` ${code('amb')}`, granted);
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

test('AC-MAT-02-01 an unknown waybill matches the one shipment of its source order id', async () => {
  const res = await match(owner, q('main', ` ${code('ORD-solo')} `));
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const body = data(res);
  assert.deepEqual(
    [body.rule, body.status, body.reason, body.source_order_id, body.shipment?.id],
    ['SECONDARY_EXACT', 'MATCHED', null, code('ORD-solo'), shipments.solo]
  );
  assert.equal(body.shipment?.order_code, code('ORD-solo'));
  assert.equal(
    (res.body as WaybillMatchResponse).meta.correlation_id,
    res.headers['x-correlation-id']
  );
});

test('AC-MAT-02-02 no candidate or several candidates leave the line unmatched', async () => {
  const twice = data(await match(owner, q('main', code('ORD-twice'))));
  assert.deepEqual(
    [twice.rule, twice.status, twice.reason, twice.shipment],
    ['SECONDARY_EXACT', 'AMBIGUOUS', 'AMBIGUOUS_CANDIDATES', null]
  );
  for (const id of [code('ORD-none'), code('ORD-solo').toLowerCase(), code('ORD-else')]) {
    const none = data(await match(owner, q('main', id)));
    assert.deepEqual(
      [none.rule, none.status, none.reason, none.shipment],
      ['SECONDARY_EXACT', 'NO_MATCH', 'NO_CANDIDATE', null]
    );
  }
  const keyless = data(await match(owner, q('main')));
  assert.deepEqual(
    [keyless.rule, keyless.reason, keyless.source_order_id],
    ['PRIMARY_EXACT', 'NO_SOURCE_ORDER_ID', null]
  );
});

test('AC-MAT-02-03 a waybill match wins and a primary AMBIGUOUS is never resolved', async () => {
  const primary = data(await match(owner, q('main', code('ORD-twice'), code('SOLO'))));
  assert.deepEqual([primary.rule, primary.shipment?.id], ['PRIMARY_EXACT', shipments.solo]);
  const ambiguous = data(await match(owner, q('main', code('ORD-amb'), code('AMB'))));
  assert.deepEqual(
    [ambiguous.rule, ambiguous.status, ambiguous.reason, ambiguous.shipment],
    ['PRIMARY_EXACT', 'AMBIGUOUS', 'AMBIGUOUS_CANDIDATES', null]
  );
});

test('AC-MAT-02-04 a bad or repeated source order id is a 400 echoing nothing', async () => {
  for (const query of [
    q('main', ''),
    q('main', 'x'.repeat(129)),
    q('main', '0901234567\u0007'),
    `${q('main', code('ORD-solo'))}&source_order_id=0901234567`,
  ]) {
    const res = await match(owner, query);
    denied(res, 400, 'VALIDATION_ERROR');
    assert.equal(res.body.error.fields[0].field, 'source_order_id');
    assert.doesNotMatch(res.text, /0901234567|ORD-solo/, query);
  }
});

test('AC-MAT-02-05 scope, shop and permission bound the secondary rule', async () => {
  assert.equal(data(await match(accountant, q('main', code('ORD-solo')))).status, 'MATCHED');
  denied(await match(accountant, q('main', code('ORD-hid'))), 404, 'RESOURCE_NOT_FOUND');
  assert.equal(data(await match(owner, q('main', code('ORD-hid')))).shipment?.id, shipments.hidden);
  denied(await match(otherOwner, q('main', code('ORD-solo'))), 404, 'RESOURCE_NOT_FOUND');
  const foreign = data(await match(otherOwner, q('foreign', code('ORD-solo'))));
  assert.equal(foreign.shipment?.id, shipments.foreign);
  denied(await match(warehouseUser, q('main', code('ORD-solo'))), 403, 'FORBIDDEN');
});

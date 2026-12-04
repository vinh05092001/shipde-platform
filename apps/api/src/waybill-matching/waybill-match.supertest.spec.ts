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
/** Per-run unique codes: shipments.tracking_code is unique per shop, never across shops. */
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
  return { token, sid };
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

async function account(merchant: string, key: string, warehouse_id: string | null) {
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

async function shipment(merchant: string, key: string, acc: string, tracking: string, wh: string) {
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: `${key}-${run}`,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: new Date(),
    },
  });
  const row = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: accounts[acc],
      tracking_code: tracking,
      warehouse_id: wh,
      current_status: 'DELIVERED',
    },
  });
  shipments[key] = row.id;
}

const match = (token: string | null, query: string) => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/waybill-matches?${query}`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const q = (acc: string, waybill: string) =>
  `carrier_account_id=${accounts[acc]}&waybill=${encodeURIComponent(waybill)}`;
const data = (res: request.Response) => (res.body as WaybillMatchResponse).data;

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
    throw new Error('[FAIL_CLOSED] Waybill matching Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Production order (body-parsers.ts): route-scoped guards run before Nest's global JSON parser.
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Matching shop' })),
  });
  const granted = await warehouse(shop, 'WH-A');
  const hidden = await warehouse(shop, 'WH-B');
  const foreignWh = await warehouse(other, 'WH-F');
  owner = (await session(shop, 'OWNER')).token;
  // ACCOUNTANT holds reconciliation:run_review_audit; this one is granted the first warehouse only.
  accountant = (await session(shop, 'ACCOUNTANT', [granted])).token;
  // WAREHOUSE does not hold reconciliation:run_review_audit.
  warehouseUser = (await session(shop, 'WAREHOUSE')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  await account(shop, 'main', granted);
  await account(shop, 'second', granted);
  await account(other, 'foreign', foreignWh);
  await shipment(shop, 'exact', 'main', code('GHNA'), granted);
  // The same waybill in another case on another account of the shop: never a candidate for 'main'.
  await shipment(shop, 'twinAccount', 'second', code('ghna'), granted);
  await shipment(shop, 'ambA', 'main', code('AMB'), granted);
  await shipment(shop, 'ambB', 'main', ` ${code('amb')}`, granted);
  // A twin stored with tabs and a newline around it: v1 trims those too, so this is AMBIGUOUS.
  await shipment(shop, 'tabA', 'main', code('TAB'), granted);
  await shipment(shop, 'tabB', 'main', `\t${code('tab')}\n\t`, granted);
  await shipment(shop, 'hidden', 'main', code('HID'), hidden);
  await shipment(other, 'foreign', 'foreign', code('GHNA'), foreignWh);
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

test('AC-MAT-01-01 a waybill typed in another case with spaces matches the one shipment', async () => {
  const res = await match(owner, q('main', `  ${code('ghna').toLowerCase()} `));
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const body = res.body as WaybillMatchResponse;
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.deepEqual(body.data, {
    carrier_account_id: accounts.main,
    normalized_waybill: code('GHNA'),
    normalization_version: 1,
    source_order_id: null,
    rule: 'PRIMARY_EXACT',
    status: 'MATCHED',
    reason: null,
    shipment: {
      id: shipments.exact,
      order_id: body.data.shipment?.order_id,
      order_code: `exact-${run}`,
      carrier_code: 'GHN',
      tracking_code: code('GHNA'),
      current_status: 'DELIVERED',
    },
  });
});

test('AC-MAT-01-02 no candidate is NO_MATCH; two codes normalizing alike are AMBIGUOUS', async () => {
  const none = data(await match(owner, q('main', code('NONE'))));
  assert.equal(none.status, 'NO_MATCH');
  assert.equal(none.shipment, null);
  const twin = data(await match(owner, q('main', code('AMB'))));
  assert.equal(twin.status, 'AMBIGUOUS');
  assert.equal(twin.shipment, null);
  const tabbed = data(await match(owner, q('main', code('TAB'))));
  assert.equal(tabbed.status, 'AMBIGUOUS');
  assert.equal(tabbed.shipment, null);
});

test('AC-MAT-01-03 the carrier account bounds the match; another shop is invisible', async () => {
  assert.equal(
    data(await match(owner, q('second', code('GHNA')))).shipment?.id,
    shipments.twinAccount
  );
  denied(await match(owner, q('foreign', code('GHNA'))), 404, 'RESOURCE_NOT_FOUND');
  denied(await match(otherOwner, q('main', code('GHNA'))), 404, 'RESOURCE_NOT_FOUND');
  denied(
    await match(owner, q('main', code('GHNA')).replace(accounts.main, randomUUID())),
    404,
    'RESOURCE_NOT_FOUND'
  );
  assert.equal(
    data(await match(otherOwner, q('foreign', code('GHNA')))).shipment?.id,
    shipments.foreign
  );
});

test('AC-MAT-01-05 a match outside the caller warehouse scope is the same 404', async () => {
  assert.equal(data(await match(accountant, q('main', code('GHNA')))).status, 'MATCHED');
  denied(await match(accountant, q('main', code('HID'))), 404, 'RESOURCE_NOT_FOUND');
  assert.equal(data(await match(owner, q('main', code('HID')))).shipment?.id, shipments.hidden);
});

test('AC-MAT-01-04 bad, repeated or unknown parameters and any body are a 400 echoing nothing', async () => {
  for (const query of [
    `carrier_account_id=${accounts.main}`,
    `carrier_account_id=not-a-uuid&waybill=A1`,
    `${q('main', 'A1')}&waybill=A2`,
    `${q('main', 'A1')}&phone=0901234567`,
    q('main', 'GHN 0901234567'),
    q('main', '%FF'),
    // Express's query parser stops at 1000 pairs; the key after them must still be refused.
    `${q('main', 'ABC')}${'&'.repeat(1000)}unknown=1`,
  ]) {
    const res = await match(owner, query);
    denied(res, 400, 'VALIDATION_ERROR');
    assert.doesNotMatch(res.text, /0901234567|not-a-uuid/, query);
  }
  const withBody = await match(owner, q('main', code('GHNA')))
    .set('Content-Type', 'application/json')
    .send('{"x":');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
});

test('AC-MAT-01-06 no session, no permission or a revoked session is refused', async () => {
  denied(await match(null, q('main', code('GHNA'))), 401, 'UNAUTHENTICATED');
  denied(await match(warehouseUser, q('main', code('GHNA'))), 403, 'FORBIDDEN');
  // The permission check comes before any parameter is validated.
  denied(await match(warehouseUser, 'phone=1'), 403, 'FORBIDDEN');
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await match(ended.token, q('main', code('GHNA')));
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});

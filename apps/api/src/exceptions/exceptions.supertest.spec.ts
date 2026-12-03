import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { ExceptionCaseStatusEnum, ExceptionTypeEnum, RoleEnum } from '@prisma/client';
import type { ExceptionWorkboxResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const HOUR = 3600 * 1000;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let scoped: string;
let accountant: string;
let otherOwner: string;
const cases: Record<string, string> = {};

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Exception workbox fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes,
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

async function warehouse(merchant: string, code: string) {
  const row = await db.warehouse.create({
    data: {
      merchant_id: merchant,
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
  return row.id;
}

/** One shipment and one case per key; `ref` is the warehouse reference stored on both. */
async function exceptionCase(
  merchant: string,
  key: string,
  ref: string | null,
  deadlineHours: number,
  cod: number,
  type: ExceptionTypeEnum = 'DELIVERY_FAIL',
  status: ExceptionCaseStatusEnum = 'OPEN'
) {
  const account = await db.carrierAccount.create({
    data: { merchant_id: merchant, carrier_code: 'GHN', label: key, encrypted_credentials: 'x' },
  });
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: `${key}-${randomUUID()}`,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: new Date(),
    },
  });
  const tracking_code = `EXC${randomUUID().replaceAll('-', '').toUpperCase()}`;
  const shipment = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: account.id,
      tracking_code,
      warehouse_id: ref,
      cod_amount: BigInt(cod),
    },
  });
  const row = await db.exceptionCase.create({
    data: {
      merchant_id: merchant,
      shipment_id: shipment.id,
      tracking_code,
      warehouse_id: ref,
      exception_type: type,
      status,
      deadline_at: new Date(Date.now() + deadlineHours * HOUR),
    },
  });
  cases[key] = row.id;
}

const list = (token: string | null, query = '') => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/exceptions${query}`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const ids = (res: request.Response) =>
  (res.body as ExceptionWorkboxResponse).data.map((item) => item.id);

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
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
    throw new Error(
      '[FAIL_CLOSED] Exception workbox Supertests require a PostgreSQL DATABASE_URL.'
    );
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Production order (body-parsers.ts): route-scoped readers run before Nest's global JSON parser.
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Exception workbox shop' })),
  });
  const grantedCode = `WH-A-${shop.slice(0, 8)}`;
  const granted = await warehouse(shop, grantedCode);
  const hidden = await warehouse(shop, `WH-B-${shop.slice(0, 8)}`);
  owner = (await session(shop, 'OWNER')).token;
  // WAREHOUSE holds shipment:track_exceptions; this user is granted the first warehouse only.
  scoped = (await session(shop, 'WAREHOUSE', [granted])).token;
  // ACCOUNTANT does not hold shipment:track_exceptions.
  accountant = (await session(shop, 'ACCOUNTANT')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  await exceptionCase(shop, 'overdue', granted, -2, 100000);
  await exceptionCase(shop, 'unplaced', null, 1, 0);
  await exceptionCase(shop, 'soonHighCod', granted, 2, 900000);
  await exceptionCase(shop, 'soonLowCod', grantedCode, 2, 50000, 'PICKUP_DELAY');
  await exceptionCase(shop, 'later', hidden, 48, 0);
  await exceptionCase(shop, 'rescued', granted, -5, 0, 'DELIVERY_FAIL', 'RESCUED');
  await exceptionCase(other, 'foreign', null, -10, 999999);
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

test('AC-EXC-02-01 the owner gets open cases by deadline, then COD, with due state', async () => {
  const res = await list(owner);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const body = res.body as ExceptionWorkboxResponse;
  // soonHighCod was created first, so its deadline is the earlier of the two.
  assert.deepEqual(ids(res), [
    cases.overdue,
    cases.unplaced,
    cases.soonHighCod,
    cases.soonLowCod,
    cases.later,
  ]);
  const [first] = body.data;
  assert.equal(first.due_state, 'OVERDUE');
  assert.equal(first.cod_amount, 100000);
  assert.equal(first.carrier_code, 'GHN');
  assert.equal(first.status, 'OPEN');
  assert.equal(body.data[2].due_state, 'DUE_SOON');
  assert.equal(body.data[4].due_state, 'ON_TRACK');
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.deepEqual([body.meta.page, body.meta.page_size], [1, 50]);
});

test('AC-EXC-02-01 equal deadlines put the higher COD first', async () => {
  const deadline = new Date(Date.now() + 30 * HOUR);
  await db.exceptionCase.updateMany({
    where: { merchant_id: shop, id: { in: [cases.soonHighCod, cases.soonLowCod] } },
    data: { deadline_at: deadline },
  });
  const res = await list(owner, '?type=DELIVERY_FAIL');
  assert.equal(res.status, 200);
  assert.deepEqual(ids(res), [cases.overdue, cases.unplaced, cases.soonHighCod, cases.later]);
  const both = await list(owner);
  const order = ids(both);
  assert.ok(order.indexOf(cases.soonHighCod) < order.indexOf(cases.soonLowCod));
});

test('AC-EXC-02-02 a warehouse-scoped user sees only cases of granted warehouses', async () => {
  const res = await list(scoped);
  assert.equal(res.status, 200);
  // Stored by row id or by the granted row's code; the other warehouse and the unplaced case stay hidden.
  const visible = ids(res);
  assert.deepEqual(
    [...visible].sort(),
    [cases.overdue, cases.soonHighCod, cases.soonLowCod].sort()
  );
});

test('AC-EXC-02-03 another shop sees only its own cases', async () => {
  const res = await list(otherOwner);
  assert.equal(res.status, 200);
  assert.deepEqual(ids(res), [cases.foreign]);
  const mine = await list(owner, '?page_size=200');
  assert.ok(!ids(mine).includes(cases.foreign));
});

test('AC-EXC-02-04 filters and paging', async () => {
  const type = await list(owner, '?type=PICKUP_DELAY');
  assert.deepEqual(ids(type), [cases.soonLowCod]);
  const closed = await list(owner, '?status=RESCUED');
  assert.deepEqual(ids(closed), [cases.rescued]);
  const all = ids(await list(owner));
  const page2 = await list(owner, '?page=2&page_size=2');
  assert.deepEqual(ids(page2), all.slice(2, 4));
  const bad = await list(owner, '?page_size=500');
  denied(bad, 400, 'VALIDATION_ERROR');
  assert.equal(bad.body.error.fields[0].field, 'page_size');
});

test('AC-EXC-02-05 no session, no permission, a body or a revoked session are refused', async () => {
  denied(await list(null), 401, 'UNAUTHENTICATED');
  denied(await list(accountant), 403, 'FORBIDDEN');
  const withBody = await list(owner).set('Content-Type', 'application/json').send('{"x":');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await list(ended.token);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});

import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { SettlementBatch, SettlementBatchListResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let accountant: string;
let warehouse: string;
let otherOwner: string;
let period: string;
let nextPeriod: string;

/** A session; non-owners act inside `carrierAccounts` and `warehouses` (D10), all by default. */
async function session(
  merchant: string,
  role: RoleEnum,
  carrierAccounts = ['*'],
  warehouses = ['*']
) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Settlement batch fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      // FEAT-BAT-01 D13: the batch list applies account and warehouse grants; all accounts here.
      store_scopes: ['*'],
      warehouse_scopes: warehouses,
      carrier_account_scopes: carrierAccounts,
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
  return { token, userId: user.id };
}

async function openPeriod(merchant: string, created_by: string, start: string, end: string) {
  const account = await db.carrierAccount.findFirst({ where: { merchant_id: merchant } });
  const carrier_account_id =
    account?.id ??
    (
      await db.carrierAccount.create({
        data: {
          merchant_id: merchant,
          carrier_code: 'GHN',
          label: `GHN ${randomUUID()}`,
          encrypted_credentials: 'fixture',
        },
      })
    ).id;
  const row = await db.auditPeriod.create({
    data: {
      merchant_id: merchant,
      carrier_account_id,
      period_start: new Date(`${start}T00:00:00Z`),
      period_end: new Date(`${end}T00:00:00Z`),
      created_by,
    },
  });
  return row.id;
}

const server = () => app.getHttpServer();
const base = (p: string) => `/api/v1/audit-periods/${p}/settlement-batches`;
const post = (token: string | null, path: string, payload: object | string) => {
  const req = request(server()).post(path).set('x-correlation-id', randomUUID());
  const authed = token === null ? req : req.set('Authorization', `Bearer ${token}`);
  return typeof payload === 'string'
    ? authed.set('Content-Type', 'application/json').send(payload)
    : authed.send(payload);
};
const get = (token: string, path: string) =>
  request(server()).get(path).set('Authorization', `Bearer ${token}`);
const register = (token: string | null, p: string, ref: string, amount = 1_000_000) =>
  post(token, base(p), { external_batch_ref: ref, carrier_reported_amount_vnd: amount });
const transfer = (token: string, p: string, id: string, reported_on = '2026-11-07') =>
  post(token, `${base(p)}/${id}/carrier-transfer`, { reported_on });
const bank = (token: string, p: string, id: string, received: number, expected_version = 0) =>
  post(token, `${base(p)}/${id}/bank-match`, {
    received_amount_vnd: received,
    expected_version,
    reason: 'Kiểm tra chứng từ',
  });
const count = (merchant: string) => db.settlementBatch.count({ where: { merchant_id: merchant } });
const status = (b: SettlementBatch) => [b.carrier_transfer_status, b.bank_status];

function denied(res: request.Response, code: number, errorCode: string) {
  assert.equal(res.status, code);
  assert.equal(res.body.error.code, errorCode);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

before(async () => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'
  // (CI copies .env.example and does not export DATABASE_URL). Never on CI=1 alone; else fail fast.
  const url =
    previousUrl?.trim() ||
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
    throw new Error('[FAIL_CLOSED] Settlement batch Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Settlement batch shop' })),
  });
  const o = await session(shop, 'OWNER');
  owner = o.token;
  // ACCOUNTANT holds all three reconciliation grants used here; WAREHOUSE holds none.
  accountant = (await session(shop, 'ACCOUNTANT')).token;
  warehouse = (await session(shop, 'WAREHOUSE')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  period = await openPeriod(shop, o.userId, '2026-11-01', '2026-11-15');
  nextPeriod = await openPeriod(shop, o.userId, '2026-11-16', '2026-11-30');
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

test('AC-BAT-02-01 manual observations never determine the official amount or status', async () => {
  const created = await register(accountant, period, 'GHN-B1');
  assert.equal(created.status, 201);
  assert.equal(created.headers.etag, undefined);
  const b1 = created.body.data as SettlementBatch;
  assert.deepEqual(status(b1), ['NOT_REPORTED', 'NO_DATA']);
  // A manual observation may precede or follow the carrier report.
  const banked = await bank(accountant, period, b1.id, 1_000_000);
  assert.equal(banked.status, 200);
  assert.deepEqual(status(banked.body.data), ['NOT_REPORTED', 'NO_DATA']);
  const reported = await transfer(accountant, period, b1.id);
  assert.deepEqual(status(reported.body.data), ['REPORTED', 'NO_DATA']);
  assert.equal(reported.body.data.carrier_reported_on, '2026-11-07');
  assert.equal(reported.body.data.bank_received_amount_vnd, null);
  assert.equal(reported.body.data.bank_observed_amount_vnd, 1_000_000);
  // Carrier first: recording any manual amount leaves bank data absent.
  const b2 = (await register(owner, period, 'GHN-B2', 500_000)).body.data as SettlementBatch;
  assert.deepEqual(status((await transfer(owner, period, b2.id)).body.data), [
    'REPORTED',
    'NO_DATA',
  ]);
  for (const [version, received] of [400_000, 600_000, 0].entries()) {
    const res = await bank(owner, period, b2.id, received, version);
    assert.equal(res.status, 200);
    assert.deepEqual(status(res.body.data), ['REPORTED', 'NO_DATA']);
    assert.equal(res.body.data.bank_observed_amount_vnd, received);
    assert.equal(res.body.data.bank_observation_version, version + 1);
  }
  const list = await get(accountant, base(period));
  assert.equal(list.status, 200);
  const body = list.body as SettlementBatchListResponse;
  assert.deepEqual(
    body.data.map((b) => [b.external_batch_ref, ...status(b)]),
    [
      ['GHN-B2', 'REPORTED', 'NO_DATA'],
      ['GHN-B1', 'REPORTED', 'NO_DATA'],
    ]
  );
  assert.equal((await get(owner, `${base(period)}?page=2&page_size=1`)).body.data.length, 1);
  assert.deepEqual((await get(owner, base(nextPeriod))).body.data, []);
});

test('AC-BAT-02-02 a batch reference is unique per carrier account; audit rows are masked', async () => {
  const before = await count(shop);
  denied(await register(owner, nextPeriod, 'GHN-B1'), 409, 'BATCH_EXISTS');
  assert.equal(await count(shop), before);
  const b1 = (await get(owner, base(period))).body.data.find(
    (b: SettlementBatch) => b.external_batch_ref === 'GHN-B1'
  ) as SettlementBatch;
  const audit = await db.auditLog.findMany({
    where: { merchant_id: shop, entity_type: 'settlement_batch', entity_id: b1.id },
    orderBy: { created_at: 'asc' },
  });
  assert.deepEqual(
    audit.map((a) => a.action),
    [
      'settlement_batch.registered',
      'settlement_batch.bank_match_recorded',
      'settlement_batch.carrier_transfer_reported',
    ]
  );
  assert.doesNotMatch(JSON.stringify(audit), /GHN-B1/);
  assert.match(audit[0].reason ?? '', /^correlation_id:[0-9a-f-]{36}$/);
  assert.deepEqual(audit[1].old_value, { bank_observed_amount_vnd: null });
  assert.equal(
    (audit[1].new_value as { bank_observed_amount_vnd: number }).bank_observed_amount_vnd,
    1_000_000
  );
  assert.equal(audit[1].reason, 'Kiểm tra chứng từ');
});

test('AC-BAT-02-03 repeating a transfer report is a no-op; another day is 409', async () => {
  const b = (await register(owner, nextPeriod, 'GHN-B3')).body.data as SettlementBatch;
  await transfer(owner, nextPeriod, b.id, '2026-11-20');
  const audits = () => db.auditLog.count({ where: { entity_id: b.id } });
  const before = await audits();
  const again = await transfer(owner, nextPeriod, b.id, '2026-11-20');
  assert.equal(again.status, 200);
  assert.equal(again.body.data.carrier_reported_on, '2026-11-20');
  assert.equal(await audits(), before);
  denied(await transfer(owner, nextPeriod, b.id, '2026-11-21'), 409, 'ALREADY_REPORTED');
});

test('AC-BAT-02-04 invalid bodies and malformed ids are canonical errors that write nothing', async () => {
  const before = await count(shop);
  const b = (await get(owner, base(period))).body.data[0] as SettlementBatch;
  const rounded = await post(
    owner,
    `${base(period)}/${b.id}/bank-match`,
    '{"received_amount_vnd":1e3}'
  );
  denied(rounded, 400, 'VALIDATION_ERROR');
  const smuggled = await post(owner, `${base(period)}/${b.id}/bank-match`, {
    received_amount_vnd: 5,
    carrier_transfer_status: 'NOT_REPORTED',
  });
  denied(smuggled, 400, 'VALIDATION_ERROR');
  assert.equal(smuggled.body.error.fields[0].field, 'carrier_transfer_status');
  denied(await register(owner, period, 'bad ref'), 400, 'VALIDATION_ERROR');
  denied(await post(owner, `${base('%FF')}`, { external_batch_ref: 'X' }), 404, 'NOT_FOUND');
  denied(await transfer(owner, period, '%FF'), 404, 'NOT_FOUND');
  // The batch exists, but not in this period.
  denied(await transfer(owner, nextPeriod, b.id), 404, 'NOT_FOUND');
  assert.equal(await count(shop), before);
  assert.equal((await get(owner, base(period))).body.data[0].bank_status, b.bank_status);
});

test('AC-BAT-02-05 sessions, grants and tenants are enforced on every route', async () => {
  const b = (await get(owner, base(period))).body.data[0] as SettlementBatch;
  denied(await register(null, period, 'X1'), 401, 'UNAUTHENTICATED');
  denied(await register(warehouse, period, 'X1'), 403, 'FORBIDDEN');
  denied(await bank(warehouse, period, b.id, 1), 403, 'FORBIDDEN');
  denied(await get(warehouse, base(period)), 403, 'FORBIDDEN');
  // Another shop sees this shop's period and batch as unknown, on every route.
  const foreign = await register(otherOwner, period, 'X1');
  denied(foreign, 404, 'NOT_FOUND');
  denied(await register(otherOwner, randomUUID(), 'X1'), 404, 'NOT_FOUND');
  denied(await transfer(otherOwner, period, b.id), 404, 'NOT_FOUND');
  denied(await bank(otherOwner, period, b.id, 1), 404, 'NOT_FOUND');
  denied(await get(otherOwner, base(period)), 404, 'NOT_FOUND');
  assert.equal(await count(other), 0);
  const after = (await get(owner, base(period))).body.data[0] as SettlementBatch;
  assert.deepEqual(status(after), status(b));
});

test('AC-BAT-02-07 writes outside the actor carrier-account or warehouse grants are the unknown-period 404', async () => {
  const { carrier_account_id } = await db.auditPeriod.findUniqueOrThrow({
    where: { merchant_id_id: { merchant_id: shop, id: period } },
  });
  const elsewhere = await db.carrierAccount.create({
    data: {
      merchant_id: shop,
      carrier_code: 'GHTK',
      label: `GHTK ${randomUUID()}`,
      encrypted_credentials: 'fixture',
    },
  });
  const otherAccount = (await session(shop, 'ACCOUNTANT', [elsewhere.id])).token;
  // The period's account has no warehouse, so a warehouse-scoped accountant is outside it too.
  const otherWarehouse = (await session(shop, 'ACCOUNTANT', ['*'], ['WH-NOT-THIS'])).token;
  const b = (await get(owner, base(period))).body.data[0] as SettlementBatch;
  const audits = () => db.auditLog.count({ where: { merchant_id: shop } });
  const before = [await count(shop), await audits()];
  for (const token of [otherAccount, otherWarehouse]) {
    denied(await register(token, period, 'GHN-B7'), 404, 'NOT_FOUND');
    denied(await transfer(token, period, b.id, '2026-11-09'), 404, 'NOT_FOUND');
    denied(await bank(token, period, b.id, 7), 404, 'NOT_FOUND');
  }
  assert.deepEqual([await count(shop), await audits()], before);
  const after = (await get(owner, base(period))).body.data[0] as SettlementBatch;
  assert.deepEqual(after, b);
  // An accountant granted exactly the period's account still writes.
  const granted = (await session(shop, 'ACCOUNTANT', [carrier_account_id])).token;
  assert.equal((await register(granted, period, 'GHN-B7')).status, 201);
});

test('a manual edit requires reason and version; two writers with one version cannot overwrite', async () => {
  const [batch] = (await get(owner, base(period))).body.data as SettlementBatch[];
  const path = `${base(period)}/${batch.id}/bank-match`;
  const v = batch.bank_observation_version;
  denied(
    await post(owner, path, { received_amount_vnd: 55, expected_version: v, reason: '  ' }),
    400,
    'VALIDATION_ERROR'
  );
  denied(
    await post(owner, path, { received_amount_vnd: 55, reason: 'Amend' }),
    400,
    'VALIDATION_ERROR'
  );
  const events = () =>
    db.auditLog.findMany({
      where: { entity_id: batch.id, action: 'settlement_batch.bank_match_recorded' },
      orderBy: { created_at: 'desc' },
    });
  const before = (await events()).length;
  const writes = await Promise.all([
    bank(owner, period, batch.id, 120_000, v),
    bank(accountant, period, batch.id, 140_000, v),
  ]);
  assert.deepEqual(writes.map((write) => write.status).sort(), [200, 409]);
  const winner = writes.find((w) => w.status === 200)!.body.data as SettlementBatch;
  const loser = writes.find((w) => w.status === 409)!;
  assert.equal(loser.body.error.code, 'VERSION_CONFLICT');
  assert.equal(winner.bank_observation_version, v + 1);
  assert.equal(winner.bank_received_amount_vnd, null);
  const actual = await events();
  assert.equal(actual.length, before + 1);
  assert.deepEqual(actual[0].old_value, {
    bank_observed_amount_vnd: batch.bank_observed_amount_vnd,
  });
  assert.equal(
    (actual[0].new_value as { bank_observed_amount_vnd: number }).bank_observed_amount_vnd,
    winner.bank_observed_amount_vnd
  );
  assert.equal(actual[0].reason, 'Kiểm tra chứng từ');
  denied(
    await bank(owner, period, batch.id, winner.bank_observed_amount_vnd!, v),
    409,
    'VERSION_CONFLICT'
  );
  assert.equal(
    (await bank(owner, period, batch.id, winner.bank_observed_amount_vnd!, v + 1)).status,
    200
  );
  assert.equal((await events()).length, before + 1);
});

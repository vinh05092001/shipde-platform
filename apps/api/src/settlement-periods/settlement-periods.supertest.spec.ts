import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { SettlementPeriodListResponse, SettlementPeriodResponse } from '@shipde/contracts';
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
let scoped: string;
let scopedUser: string;
let warehouse: string;
let otherOwner: string;
let ghn: string;
let ghtk: string;
let foreignAccount: string;

const PATH = '/api/v1/audit-periods';
const range = (period_start: string, period_end: string, carrier_account_id = ghn) => ({
  carrier_account_id,
  period_start,
  period_end,
});

async function session(merchant: string, role: RoleEnum, onUser?: (id: string) => void) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Settlement period fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: ['*'],
    },
  });
  onUser?.(user.id);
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

async function account(merchant: string, carrier: 'GHN' | 'GHTK') {
  const row = await db.carrierAccount.create({
    data: {
      merchant_id: merchant,
      carrier_code: carrier,
      label: `${carrier} ${randomUUID()}`,
      encrypted_credentials: 'fixture',
    },
  });
  return row.id;
}

const server = () => app.getHttpServer();
const post = (token: string, payload: object) =>
  request(server()).post(PATH).set('Authorization', `Bearer ${token}`).send(payload);
const get = (token: string | null, query = '') => {
  const req = request(server()).get(`${PATH}${query}`).set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const count = (merchant: string) => db.auditPeriod.count({ where: { merchant_id: merchant } });

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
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
    !parsed ||
    !/^postgres(ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error(
      '[FAIL_CLOSED] Settlement period Supertests require a PostgreSQL DATABASE_URL.'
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Settlement period shop' })),
  });
  owner = await session(shop, 'OWNER');
  // ACCOUNTANT holds reconciliation:run_review_audit; WAREHOUSE holds no reconciliation grant.
  accountant = await session(shop, 'ACCOUNTANT');
  // An accountant whose carrier account grant is narrowed to GHTK after the accounts exist (D6).
  scoped = await session(shop, 'ACCOUNTANT', (id) => {
    scopedUser = id;
  });
  warehouse = await session(shop, 'WAREHOUSE');
  otherOwner = await session(other, 'OWNER');
  ghn = await account(shop, 'GHN');
  ghtk = await account(shop, 'GHTK');
  foreignAccount = await account(other, 'GHN');
  await db.user.update({ where: { id: scopedUser }, data: { carrier_account_scopes: [ghtk] } });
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

test('AC-BAT-01-01 an accountant opens a period with a masked audit row', async () => {
  const res = await post(accountant, range('2026-11-01', '2026-11-15'));
  assert.equal(res.status, 201);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const created = (res.body as SettlementPeriodResponse).data;
  assert.deepEqual(
    { ...created, id: undefined, created_by: undefined, created_at: undefined },
    {
      ...range('2026-11-01', '2026-11-15'),
      status: 'OPEN',
      // FEAT-BAT-03: an open period reports no close yet.
      closed_at: null,
      closed_by: null,
      id: undefined,
      created_by: undefined,
      created_at: undefined,
    }
  );
  const audit = await db.auditLog.findFirstOrThrow({
    where: { merchant_id: shop, entity_type: 'settlement_period', entity_id: created.id },
  });
  assert.equal(audit.action, 'settlement_period.opened');
  assert.equal(audit.reason, `correlation_id:${res.body.meta.correlation_id}`);
  // The next period may start the day after; the same day is an overlap.
  assert.equal((await post(owner, range('2026-11-16', '2026-11-30'))).status, 201);
});

test('AC-BAT-01-02 an invalid body is rejected over HTTP and creates nothing', async () => {
  const before = await count(shop);
  const res = await post(owner, { ...range('2026-12-01', '2026-12-31'), merchant_id: other });
  denied(res, 400, 'VALIDATION_ERROR');
  assert.equal(res.body.error.fields[0].field, 'merchant_id');
  denied(await post(owner, range('2026-12-31', '2026-12-01')), 400, 'VALIDATION_ERROR');
  const dup = await request(server())
    .post(PATH)
    .set('Authorization', `Bearer ${owner}`)
    .set('Content-Type', 'application/json')
    .send(
      `{"carrier_account_id":"${ghn}","period_start":"2026-12-01","period_start":"2026-12-02","period_end":"2026-12-31"}`
    );
  denied(dup, 400, 'VALIDATION_ERROR');
  assert.equal(await count(shop), before);
  assert.equal(await count(other), 0);
});

test('AC-BAT-01-03 overlapping periods of one account are refused; other accounts are free', async () => {
  const before = await count(shop);
  denied(await post(owner, range('2026-11-15', '2026-11-20')), 409, 'PERIOD_OVERLAP');
  denied(await post(owner, range('2026-10-01', '2026-11-01')), 409, 'PERIOD_OVERLAP');
  assert.equal(await count(shop), before);
  assert.equal((await post(owner, range('2026-11-01', '2026-11-30', ghtk))).status, 201);
});

test('AC-BAT-01-04 sessions, grants and tenants are enforced on every route', async () => {
  denied(await get(null), 401, 'UNAUTHENTICATED');
  denied(
    await request(server()).post(PATH).send(range('2027-01-01', '2027-01-31')),
    401,
    'UNAUTHENTICATED'
  );
  // D7: a malformed or oversized body never answers before the session and grant checks.
  const raw = (token: string | null, text: string) => {
    const req = request(server()).post(PATH).set('Content-Type', 'application/json');
    return (token === null ? req : req.set('Authorization', `Bearer ${token}`)).send(text);
  };
  denied(await raw(null, '{"carrier_account_id":'), 401, 'UNAUTHENTICATED');
  denied(await raw(null, `{"x":"${'a'.repeat(5000)}"}`), 401, 'UNAUTHENTICATED');
  denied(await raw(warehouse, '{"carrier_account_id":'), 403, 'FORBIDDEN');
  denied(await raw(owner, '{"carrier_account_id":'), 400, 'VALIDATION_ERROR');
  denied(await raw(owner, `{"x":"${'a'.repeat(5000)}"}`), 413, 'PAYLOAD_TOO_LARGE');
  denied(await post(warehouse, range('2027-01-01', '2027-01-31')), 403, 'FORBIDDEN');
  denied(await get(warehouse), 403, 'FORBIDDEN');
  // Another shop's account is the same 404 as an unknown one, and nothing is written.
  const foreign = await post(owner, range('2027-01-01', '2027-01-31', foreignAccount));
  denied(foreign, 404, 'NOT_FOUND');
  const unknown = await post(owner, range('2027-01-01', '2027-01-31', randomUUID()));
  assert.deepEqual(unknown.body.error, foreign.body.error);
  denied(await post(otherOwner, range('2027-01-01', '2027-01-31')), 404, 'NOT_FOUND');
  assert.equal(await count(other), 0);
  const list = await get(otherOwner);
  assert.equal(list.status, 200);
  assert.deepEqual((list.body as SettlementPeriodListResponse).data, []);
  const filtered = await get(otherOwner, `?carrier_account_id=${ghn}`);
  assert.deepEqual(filtered.body.data, []);
});

test('AC-BAT-01-05 list filters by account, orders latest first and validates paging', async () => {
  const all = await get(accountant);
  assert.equal(all.status, 200);
  assert.equal(all.headers.etag, undefined);
  const body = all.body as SettlementPeriodListResponse;
  assert.deepEqual(body.meta.page, 1);
  assert.deepEqual(
    body.data.map((p) => p.period_start),
    ['2026-11-16', '2026-11-01', '2026-11-01']
  );
  const ghnOnly = await get(accountant, `?carrier_account_id=${ghn}`);
  assert.deepEqual(
    (ghnOnly.body as SettlementPeriodListResponse).data.map((p) => p.period_end),
    ['2026-11-30', '2026-11-15']
  );
  const page = await get(owner, '?page=2&page_size=2');
  assert.equal(page.body.data.length, 1);
  assert.equal(page.body.meta.page_size, 2);
  denied(await get(owner, '?page_size=201'), 400, 'VALIDATION_ERROR');
  denied(await get(owner, '?carrier_account_id=nope'), 400, 'VALIDATION_ERROR');
});

test('AC-BAT-01-04 an accountant scoped to one carrier account sees and opens only that account', async () => {
  const list = await get(scoped);
  assert.equal(list.status, 200);
  const data = (list.body as SettlementPeriodListResponse).data;
  assert.ok(data.length > 0);
  assert.ok(data.every((p) => p.carrier_account_id === ghtk));
  assert.deepEqual((await get(scoped, `?carrier_account_id=${ghn}`)).body.data, []);
  // An ungranted account of the shop is the same 404 as an unknown one, and nothing is written.
  const before = await count(shop);
  const ungranted = await post(scoped, range('2027-03-01', '2027-03-31', ghn));
  denied(ungranted, 404, 'NOT_FOUND');
  const unknown = await post(scoped, range('2027-03-01', '2027-03-31', randomUUID()));
  assert.deepEqual(ungranted.body.error, unknown.body.error);
  assert.equal(await count(shop), before);
  // The account's own accountant can still open exactly those dates.
  assert.equal((await post(accountant, range('2027-03-01', '2027-03-31'))).status, 201);
  assert.equal((await post(scoped, range('2027-03-01', '2027-03-31', ghtk))).status, 201);
});

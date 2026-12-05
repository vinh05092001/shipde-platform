import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { CarrierCodeEnum, RoleEnum } from '@prisma/client';
import type { SettlementPeriodResponse } from '@shipde/contracts';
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
let account: string;
let otherAccount: string;
// An accountant and a finance approver whose carrier-account grant is only `account` (FEAT-BAT-01 D6).
let scopedAccountant: string;
let scopedFinance: string;

const reopenBody = { reason_code: 'BANK_CORRECTION', note: 'Ngân hàng điều chỉnh giao dịch' };

async function session(
  merchant: string,
  role: RoleEnum,
  carrierAccounts = ['*'],
  customRoleId: string | null = null
) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Period close fixture',
      password_hash: 'fixture',
      role,
      custom_role_id: customRoleId,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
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
  return token;
}

let month = 0;
/** A fresh OPEN period of this shop's account; each test uses its own month. */
async function period(carrierAccount = account) {
  month += 1;
  const row = await db.auditPeriod.create({
    data: {
      merchant_id: shop,
      carrier_account_id: carrierAccount,
      period_start: new Date(Date.UTC(2025, month, 1)),
      period_end: new Date(Date.UTC(2025, month, 20)),
      status: 'OPEN',
      created_by: randomUUID(),
    },
  });
  return row.id;
}

const server = () => app.getHttpServer();
/** Built only when awaited. A null token sends no Authorization header. */
function command(
  token: string | null,
  id: string,
  action: 'close' | 'reopen',
  body?: object,
  key: string | null = randomUUID()
) {
  let req = request(server()).post(`/api/v1/audit-periods/${id}/${action}`);
  if (token !== null) req = req.set('Authorization', `Bearer ${token}`);
  if (key !== null) req = req.set('Idempotency-Key', key);
  return body === undefined ? req : req.send(body);
}
const statusOf = async (id: string) =>
  (await db.auditPeriod.findUniqueOrThrow({ where: { id } })).status;
const transitions = (id: string) =>
  db.auditPeriodTransition.findMany({
    where: { merchant_id: shop, audit_period_id: id },
    orderBy: { created_at: 'asc' },
  });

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
    throw new Error('[FAIL_CLOSED] Period close Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Production order (body-parsers.ts): path guard and route readers before Nest's JSON parser.
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Period close shop' })),
  });
  // OWNER holds every grant; ACCOUNTANT runs audits but is not a finance approver;
  // WAREHOUSE holds no reconciliation grant.
  owner = await session(shop, 'OWNER');
  accountant = await session(shop, 'ACCOUNTANT');
  warehouse = await session(shop, 'WAREHOUSE');
  otherOwner = await session(other, 'OWNER');
  const carrierAccount = async (carrier_code: CarrierCodeEnum) =>
    (
      await db.carrierAccount.create({
        data: {
          merchant_id: shop,
          carrier_code,
          label: `${carrier_code} ${randomUUID()}`,
          encrypted_credentials: 'fixture',
        },
      })
    ).id;
  account = await carrierAccount('GHN');
  otherAccount = await carrierAccount('GHTK');
  scopedAccountant = await session(shop, 'ACCOUNTANT', [account]);
  // A finance approver: the reopen grant through a shop role (FINANCE is not a RoleEnum value).
  const grants = await db.permission.findMany({
    where: {
      code: { in: ['reconciliation:run_review_audit', 'reconciliation:approve_rate_policy'] },
    },
  });
  assert.equal(grants.length, 2);
  const name = `period-finance-${randomUUID()}`;
  const financeRole = await db.role.create({
    data: { merchant_id: shop, name, name_lower: name, is_system: false },
  });
  await db.rolePermission.createMany({
    data: grants.map((p) => ({ role_id: financeRole.id, permission_id: p.id })),
  });
  scopedFinance = await session(shop, 'ACCOUNTANT', [account], financeRole.id);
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

test('AC-BAT-03-01 an accountant closes a period once; a replay returns the first answer', async () => {
  const id = await period();
  const key = randomUUID();
  const res = await command(accountant, id, 'close', undefined, key);
  assert.equal(res.status, 200);
  assert.equal(res.headers.etag, undefined);
  const closed = (res.body as SettlementPeriodResponse).data;
  assert.equal(closed.status, 'CLOSED');
  assert.equal(typeof closed.closed_at, 'string');
  assert.equal(await statusOf(id), 'CLOSED');
  const replay = await command(accountant, id, 'close', {}, key);
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.body.data, closed);
  denied(await command(owner, id, 'close'), 409, 'PERIOD_CLOSED');
  assert.equal((await transitions(id)).length, 1);
  const audit = await db.auditLog.findMany({
    where: { merchant_id: shop, entity_id: id, action: 'settlement_period.closed' },
  });
  assert.equal(audit.length, 1);
  assert.equal(audit[0].reason, `correlation_id:${res.body.meta.correlation_id}`);
});

test('AC-BAT-03-02 only a finance approver reopens, with a reason kept out of the audit row', async () => {
  const id = await period();
  assert.equal((await command(accountant, id, 'close')).status, 200);
  denied(await command(accountant, id, 'reopen', reopenBody), 403, 'FORBIDDEN');
  const key = randomUUID();
  const res = await command(owner, id, 'reopen', reopenBody, key);
  assert.equal(res.status, 200);
  const opened = (res.body as SettlementPeriodResponse).data;
  assert.deepEqual([opened.status, opened.closed_at, opened.closed_by], ['OPEN', null, null]);
  const [, reopen] = await transitions(id);
  assert.deepEqual(
    [reopen.action, reopen.reason_code, reopen.note],
    ['REOPEN', 'BANK_CORRECTION', reopenBody.note]
  );
  const audit = await db.auditLog.findFirstOrThrow({
    where: { merchant_id: shop, entity_id: id, action: 'settlement_period.reopened' },
  });
  assert.doesNotMatch(JSON.stringify(audit), /Ngân hàng/);
  const changed = { ...reopenBody, reason_code: 'OTHER' };
  denied(await command(owner, id, 'reopen', changed, key), 409, 'IDEMPOTENCY_CONFLICT');
  denied(await command(owner, id, 'reopen', reopenBody), 409, 'PERIOD_NOT_CLOSED');
  // The period can be closed again after the adjustment.
  assert.equal((await command(accountant, id, 'close')).body.data.status, 'CLOSED');
  assert.equal((await transitions(id)).length, 3);
});

test('AC-BAT-03-03 sessions, grants and tenants are enforced; foreign and malformed ids are 404', async () => {
  const id = await period();
  denied(await command(null, id, 'close'), 401, 'UNAUTHENTICATED');
  denied(await command(warehouse, id, 'close'), 403, 'FORBIDDEN');
  const foreign = await command(otherOwner, id, 'close');
  denied(foreign, 404, 'NOT_FOUND');
  const unknown = await command(owner, randomUUID(), 'close');
  assert.deepEqual(unknown.body.error, foreign.body.error);
  denied(await command(otherOwner, id, 'reopen', reopenBody), 404, 'NOT_FOUND');
  const malformed = await request(server())
    .post('/api/v1/audit-periods/%FF/close')
    .set('Authorization', `Bearer ${owner}`)
    .set('Idempotency-Key', randomUUID());
  denied(malformed, 404, 'NOT_FOUND');
  assert.equal(await statusOf(id), 'OPEN');
  assert.equal((await transitions(id)).length, 0);
});

test('AC-BAT-03-04 invalid commands are 400 by field name and change nothing', async () => {
  const id = await period();
  const noKey = await command(owner, id, 'close', undefined, null);
  denied(noKey, 400, 'VALIDATION_ERROR');
  assert.equal(noKey.body.error.fields[0].field, 'Idempotency-Key');
  denied(await command(owner, id, 'close', { merchant_id: other }), 400, 'VALIDATION_ERROR');
  assert.equal((await command(owner, id, 'close')).status, 200);
  const blank = await command(owner, id, 'reopen', { ...reopenBody, note: '   ' });
  denied(blank, 400, 'VALIDATION_ERROR');
  assert.equal(blank.body.error.fields[0].field, 'note');
  const dup = await command(owner, id, 'reopen')
    .set('Content-Type', 'application/json')
    .send('{"reason_code":"OTHER","reason_code":"BANK_CORRECTION","note":"x"}');
  denied(dup, 400, 'VALIDATION_ERROR');
  assert.equal(await statusOf(id), 'CLOSED');
  assert.equal((await transitions(id)).length, 1);
});

test('AC-BAT-03-03 a period of an ungranted carrier account is the same 404 for close and reopen', async () => {
  const id = await period(otherAccount);
  const unknown = await command(owner, randomUUID(), 'close');
  const close = await command(scopedAccountant, id, 'close');
  denied(close, 404, 'NOT_FOUND');
  assert.deepEqual(close.body.error, unknown.body.error);
  assert.equal(await statusOf(id), 'OPEN');
  assert.equal((await command(owner, id, 'close')).status, 200);
  const reopen = await command(scopedFinance, id, 'reopen', reopenBody);
  denied(reopen, 404, 'NOT_FOUND');
  assert.equal(await statusOf(id), 'CLOSED');
  assert.equal((await transitions(id)).length, 1);
  // The same actors still act on periods of their granted account.
  const granted = await period();
  assert.equal((await command(scopedAccountant, granted, 'close')).status, 200);
  assert.equal((await command(scopedFinance, granted, 'reopen', reopenBody)).status, 200);
});

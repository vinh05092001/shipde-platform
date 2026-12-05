import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { SettlementThreshold } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

/** FEAT-SET-02 A2 over HTTP and PostgreSQL: approval (D10-D14) and the effective version (D11). */
const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const PATH = '/api/v1/policies/settlement-thresholds';
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let approver: string;
let accountant: string;
let otherOwner: string;
let accountA: string;
let accountB: string;
let otherAccount: string;

async function account(merchant: string, label: string) {
  const row = await db.carrierAccount.create({
    data: {
      merchant_id: merchant,
      carrier_code: 'GHN',
      label: `${label}-${randomUUID().slice(0, 8)}`,
      encrypted_credentials: 'fixture',
    },
  });
  return row.id;
}

async function session(merchant: string, role: RoleEnum, accounts: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Threshold fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: accounts,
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

const accountFor = (merchant: string) => account(merchant, 'E');

const server = () => app.getHttpServer();
const auth = (req: request.Test, token: string | null) =>
  token === null ? req : req.set('Authorization', `Bearer ${token}`);

async function draft(token: string, account: string, effective_from: string, vnd = 500000) {
  const res = await auth(request(server()).post(PATH), token).send({
    carrier_account_id: account,
    minimum_remittance_vnd: vnd,
    source_reference: 'Hop dong GHN 2026, phu luc COD - lien he 0901234567',
    effective_from,
  });
  assert.equal(res.status, 201);
  return res.body.data as SettlementThreshold;
}

const approve = (token: string | null, id: string) =>
  auth(request(server()).post(`${PATH}/${id}/approve`), token).set(
    'x-correlation-id',
    randomUUID()
  );
const effective = (token: string, account: string, on: string) =>
  auth(request(server()).get(`${PATH}/effective?carrier_account_id=${account}&on=${on}`), token);
const statusOf = async (id: string) =>
  (await db.settlementThresholdVersion.findUniqueOrThrow({ where: { id } })).status;

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
}

before(async () => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'
  // (CI copies .env.example and does not export DATABASE_URL). Never on CI=1 alone; else fail.
  const url =
    previousUrl
      ?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (!parsed || !/^postgres(?:ql)?:$/.test(parsed.protocol) || !parsed.hostname)
    throw new Error(
      '[FAIL_CLOSED] Settlement threshold approval Supertests require a PostgreSQL URL.'
    );
  if (parsed.pathname.replace(/^\//, '') === '')
    throw new Error(
      '[FAIL_CLOSED] Settlement threshold approval Supertests require a database name.'
    );
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Production order (body-parsers.ts): route-scoped readers run before the global JSON parser.
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Threshold shop' })),
  });
  accountA = await account(shop, 'A');
  accountB = await account(shop, 'B');
  otherAccount = await account(other, 'X');
  owner = await session(shop, 'OWNER');
  // A second owner is the checker: OWNER holds both the author and the approve grant.
  approver = await session(shop, 'OWNER');
  // ACCOUNTANT views contract rates but holds neither the author nor the approve grant.
  accountant = await session(shop, 'ACCOUNTANT');
  otherOwner = await session(other, 'OWNER');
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

test('AC-SET-02-08 a different user approves a draft once, with one masked audit row', async () => {
  const v = await draft(owner, accountA, '2026-12-01');
  const res = await approve(approver, v.id);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  const approved = res.body.data as SettlementThreshold;
  assert.equal(approved.status, 'APPROVED');
  assert.equal(typeof approved.approved_by, 'string');
  assert.equal(typeof approved.approved_at, 'string');
  const audits = await db.auditLog.findMany({
    where: { merchant_id: shop, entity_id: v.id, action: 'settlement_threshold.approved' },
  });
  assert.equal(audits.length, 1);
  assert.doesNotMatch(JSON.stringify(audits[0].new_value), /0901234567|Hop dong/);
  denied(await approve(owner, v.id), 409, 'INVALID_STATE_TRANSITION');
});

test('AC-SET-02-09 the author and a user without the approve grant cannot approve', async () => {
  const v = await draft(owner, accountB, '2026-12-01');
  denied(await approve(owner, v.id), 403, 'SELF_REVIEW_FORBIDDEN');
  denied(await approve(accountant, v.id), 403, 'FORBIDDEN');
  assert.equal(await statusOf(v.id), 'DRAFT');
  const audits = await db.auditLog.count({
    where: { entity_id: v.id, action: 'settlement_threshold.approved' },
  });
  assert.equal(audits, 0);
});

test('AC-SET-02-10 one approved version per account and start date', async () => {
  const first = await draft(owner, accountB, '2027-01-01');
  assert.equal((await approve(approver, first.id)).status, 200);
  const same = await draft(owner, accountB, '2027-01-01', 700000);
  denied(await approve(approver, same.id), 409, 'EFFECTIVE_DATE_TAKEN');
  assert.equal(await statusOf(same.id), 'DRAFT');
  const later = await draft(owner, accountB, '2027-02-01', 800000);
  assert.equal((await approve(approver, later.id)).status, 200);
});

test('AC-SET-02-11 the effective version is the latest approved start on or before the date', async () => {
  const account = await accountFor(shop);
  assert.equal((await effective(owner, account, '2027-03-01')).body.data, null);
  const jan = await draft(owner, account, '2027-01-01', 100000);
  await draft(owner, account, '2027-01-15', 150000);
  assert.equal((await effective(owner, account, '2027-03-01')).body.data, null, 'drafts never');
  await approve(approver, jan.id);
  const mar = await draft(owner, account, '2027-03-01', 300000);
  await approve(approver, mar.id);
  assert.equal((await effective(owner, account, '2026-12-31')).body.data, null);
  assert.equal((await effective(accountant, account, '2027-01-01')).body.data.id, jan.id);
  assert.equal((await effective(owner, account, '2027-02-28')).body.data.id, jan.id);
  assert.equal((await effective(owner, account, '2027-03-01')).body.data.id, mar.id);
  assert.equal((await effective(otherOwner, account, '2027-03-01')).body.data, null);
  denied(await effective(owner, account, '2027-02-30'), 400, 'VALIDATION_ERROR');
  denied(
    await auth(request(server()).get(`${PATH}/effective?carrier_account_id=${account}`), owner),
    400,
    'VALIDATION_ERROR'
  );
});

test('AC-SET-02-12 bad ids are the same 404 after the guards; a body is 400', async () => {
  const v = await draft(owner, accountA, '2027-06-01');
  denied(await approve(null, v.id), 401, 'UNAUTHENTICATED');
  denied(await approve(null, '%FF'), 401, 'UNAUTHENTICATED');
  const foreign = await draft(otherOwner, otherAccount, '2027-06-01');
  for (const id of [randomUUID(), 'not-a-uuid', '%FF', foreign.id]) {
    denied(await approve(approver, id), 404, 'NOT_FOUND');
  }
  assert.equal(await statusOf(foreign.id), 'DRAFT');
  const withBody = await approve(approver, v.id).send({ status: 'APPROVED' });
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(await statusOf(v.id), 'DRAFT');
});

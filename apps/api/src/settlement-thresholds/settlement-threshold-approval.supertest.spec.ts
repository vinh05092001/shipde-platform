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
import { SettlementOpeningCarryService } from './settlement-opening-carry.service';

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

async function session(
  merchant: string,
  role: RoleEnum,
  accounts: string[] = ['*'],
  customRoleId: string | null = null
) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Threshold fixture',
      password_hash: 'fixture',
      role,
      custom_role_id: customRoleId,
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

test('A3 opening carry uses referenced evidence and supports scoped recovery after a lost response', async (t) => {
  const account = await accountFor(shop);
  await db.settlementPolicyVersion.createMany({
    data: [account, accountB].map((carrier_account_id) => ({
      merchant_id: shop,
      carrier_account_id,
      version: 1,
      status: 'APPROVED',
      eligibility_days_after_delivery: 0,
      batch_weekdays: [2],
      batch_cutoff_time: '17:00',
      transfer_lag_business_days: 0,
      holidays: [],
      source_reference: 'Policy fixture',
      effective_from: new Date('2026-01-01Z'),
      created_by: randomUUID(),
      submitted_by: randomUUID(),
      submitted_at: new Date(),
      reviewed_by: randomUUID(),
      reviewed_at: new Date(),
    })),
  });
  // The first fixture already has COD history when opening carry is introduced.
  const orderCode = randomUUID();
  const historicalOrder = await db.order.create({
    data: {
      merchant_id: shop,
      order_code: orderCode,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: new Date('2026-11-24T01:00:00Z'),
    },
  });
  await db.shipment.create({
    data: {
      merchant_id: shop,
      carrier_account_id: account,
      order_id: historicalOrder.id,
      order_code: orderCode,
      carrier_code: 'GHN',
      tracking_code: orderCode,
      current_status: 'DELIVERED',
      delivered_at: new Date('2026-11-24T03:00:00Z'),
      cod_amount: 125_000n,
    },
  });
  const permissions = await db.permission.findMany({
    where: {
      code: { in: ['reconciliation:author_rate_policy', 'reconciliation:approve_rate_policy'] },
    },
  });
  assert.equal(permissions.length, 2);
  const roles = new Map<string, string>();
  for (const permission of permissions) {
    const name = `opening-carry-fixture-${randomUUID()}`;
    const role = await db.role.create({
      data: { merchant_id: shop, name, name_lower: name, is_system: false },
    });
    await db.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    roles.set(permission.code, role.id);
  }
  const authorRole = roles.get('reconciliation:author_rate_policy')!;
  const checkerRole = roles.get('reconciliation:approve_rate_policy')!;
  const scopedAuthor = await session(shop, 'ACCOUNTANT', [account, accountB], authorRole);
  const outOfGrantAuthor = await session(shop, 'ACCOUNTANT', [accountA], authorRole);
  const outOfGrantChecker = await session(shop, 'ACCOUNTANT', [accountA], checkerRole);
  const noAccounts = await session(shop, 'ACCOUNTANT', [], checkerRole);
  const scopedChecker = await session(shop, 'ACCOUNTANT', [account], checkerRole);
  const path = `${PATH}/opening-carry`;
  const post = (token: string | null) => auth(request(server()).post(path), token);
  const getCarry = (token: string | null, id: string) =>
    auth(request(server()).get(`${path}/${id}`), token);
  const discover = (token: string | null, accountId: string) =>
    auth(request(server()).get(path), token).query({ carrier_account_id: accountId });
  const approveCarry = (token: string | null, id: string) =>
    auth(request(server()).post(`${path}/${id}/approve`), token);
  const omitted = {
    carrier_account_id: account,
    first_cutoff: '2026-12-01T10:00:00Z',
    source_reference: 'Previous closing fixture',
  };
  const body = { ...omitted, opening_carry_vnd: 125_000 };
  const fresh = { ...omitted, carrier_account_id: accountB };
  const newAccount = {
    ...fresh,
    source_kind: 'CARRIER_NEW_ACCOUNT_CONFIRMATION',
    source_reference: 'Carrier initial reconciliation fixture',
  };
  for (const input of [omitted, fresh]) {
    const missing = await post(scopedAuthor).send(input);
    denied(missing, 400, 'VALIDATION_ERROR');
    assert.equal(missing.body.error.fields[0].field, 'opening_carry_vnd');
  }
  denied(await post(null).send(body), 401, 'UNAUTHENTICATED');
  denied(await post(accountant).send(body), 403, 'FORBIDDEN');
  denied(await post(scopedChecker).send(body), 403, 'FORBIDDEN');
  for (const actor of [otherOwner, outOfGrantAuthor]) {
    denied(await post(actor).send(body), 404, 'NOT_FOUND');
  }
  denied(await post(owner).send({ ...body, source_reference: ' ' }), 400, 'VALIDATION_ERROR');
  for (const input of [
    { ...newAccount, opening_carry_vnd: 1 },
    { ...newAccount, opening_carry_vnd: null },
    { ...newAccount, source_reference: undefined },
    { ...fresh, source_kind: 'PRIOR_CARRIER_CLOSE' },
    { ...body, source_kind: 'CONNECTED_LOCALLY' },
  ]) {
    denied(await post(scopedAuthor).send(input), 400, 'VALIDATION_ERROR');
  }
  denied(
    await post(scopedAuthor)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(newAccount).replace(/}$/, ',"opening_carry_vnd":0.0}')),
    400,
    'VALIDATION_ERROR'
  );
  denied(
    await post(owner)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify(omitted).replace(/}$/, ',"opening_carry_vnd":1.0}')),
    400,
    'VALIDATION_ERROR'
  );
  denied(
    await post(owner).send({ ...body, first_cutoff: '2026-12-01T10:01:00Z' }),
    400,
    'VALIDATION_ERROR'
  );
  const merchants = { in: [shop, other] };
  assert.equal(await db.settlementOpeningCarry.count({ where: { merchant_id: merchants } }), 0);
  const created = await post(scopedAuthor).send(body);
  assert.equal(created.status, 201);
  const { id } = created.body.data;
  assert.equal(created.body.data.opening_carry_vnd, body.opening_carry_vnd);
  assert.equal(created.body.data.status, 'DRAFT');
  assert.equal(created.body.data.source_kind, 'PRIOR_CARRIER_CLOSE');
  assert.equal(created.body.data.source_reference, undefined);
  denied(await post(scopedAuthor).send(body), 409, 'INVALID_STATE_TRANSITION');
  denied(await discover(null, account), 401, 'UNAUTHENTICATED');
  denied(await discover(accountant, account), 403, 'FORBIDDEN');
  for (const actor of [otherOwner, outOfGrantAuthor, outOfGrantChecker, noAccounts]) {
    denied(await discover(actor, account), 404, 'NOT_FOUND');
  }
  denied(await discover(scopedChecker, 'invalid'), 400, 'VALIDATION_ERROR');
  denied(
    await auth(
      request(server()).get(`${path}?carrier_account_id=${account}&carrier_account_id=${accountB}`),
      scopedChecker
    ),
    400,
    'VALIDATION_ERROR'
  );
  denied(await discover(scopedChecker, account).send(body), 400, 'VALIDATION_ERROR');
  for (const actor of [scopedAuthor, scopedChecker]) {
    const current = await discover(actor, account);
    assert.equal(current.status, 200);
    assert.deepEqual(current.body.data, { id, status: 'DRAFT' });
    assert.equal(current.headers['cache-control'], 'private, no-store');
    assert.equal(current.headers.etag, undefined);
  }
  const explicitZero = await post(owner).send({ ...fresh, opening_carry_vnd: 0 });
  assert.equal(explicitZero.status, 201);
  assert.equal(explicitZero.body.data.opening_carry_vnd, 0);
  assert.equal(explicitZero.body.data.status, 'DRAFT');
  assert.equal(explicitZero.body.data.source_kind, 'PRIOR_CARRIER_CLOSE');
  denied(await approveCarry(owner, explicitZero.body.data.id), 403, 'SELF_REVIEW_FORBIDDEN');
  denied(await getCarry(scopedChecker, explicitZero.body.data.id), 404, 'NOT_FOUND');
  denied(await getCarry(null, '%FF'), 401, 'UNAUTHENTICATED');
  for (const actor of [accountant, scopedAuthor]) {
    denied(await getCarry(actor, id), 403, 'FORBIDDEN');
  }
  for (const actor of [otherOwner, outOfGrantChecker, noAccounts]) {
    const response = await getCarry(actor, id);
    denied(response, 404, 'NOT_FOUND');
    assert.ok(!response.text.includes(body.source_reference));
  }
  for (const badId of [randomUUID(), 'not-a-uuid', '%FF']) {
    denied(await getCarry(scopedChecker, badId), 404, 'NOT_FOUND');
  }
  const rejectedBody = await getCarry(scopedChecker, id).send(body);
  denied(rejectedBody, 400, 'VALIDATION_ERROR');
  assert.ok(!rejectedBody.text.includes(body.source_reference));
  const detail = await getCarry(scopedChecker, id);
  assert.equal(detail.status, 200);
  assert.equal(detail.headers['cache-control'], 'private, no-store');
  assert.equal(detail.headers.etag, undefined);
  assert.equal(detail.body.data.id, id);
  assert.equal(detail.body.data.opening_carry_vnd, body.opening_carry_vnd);
  assert.equal(detail.body.data.status, 'DRAFT');
  assert.equal(detail.body.data.source_kind, 'PRIOR_CARRIER_CLOSE');
  assert.ok(detail.body.data.source_reference === body.source_reference);
  denied(await approveCarry(null, id), 401, 'UNAUTHENTICATED');
  denied(await approveCarry(scopedAuthor, id), 403, 'FORBIDDEN');
  for (const actor of [otherOwner, outOfGrantChecker, noAccounts]) {
    denied(await approveCarry(actor, id), 404, 'NOT_FOUND');
  }
  denied(await approveCarry(approver, '%FF'), 404, 'NOT_FOUND');
  assert.equal(
    await db.settlementOpeningCarry.count({ where: { merchant_id: merchants, approved_by: null } }),
    2
  );
  assert.equal(
    await db.auditLog.count({
      where: { merchant_id: merchants, entity_type: 'settlement_opening_carry' },
    }),
    2
  );
  const approved = await approveCarry(scopedChecker, id);
  assert.equal(approved.status, 200);
  assert.equal(approved.body.data.status, 'APPROVED');
  assert.equal(approved.body.data.source_reference, undefined);
  assert.notEqual(approved.body.data.created_by, approved.body.data.approved_by);
  const audits = await db.auditLog.findMany({ where: { merchant_id: shop, entity_id: id } });
  assert.equal(audits.length, 2);
  assert.doesNotMatch(JSON.stringify(audits.map((a) => a.new_value)), /Previous closing fixture/);

  const staleId = explicitZero.body.data.id;
  const staleDetail = await getCarry(approver, staleId);
  assert.equal(staleDetail.status, 200);
  assert.equal(staleDetail.body.data.opening_carry_vnd, 0);
  assert.equal(staleDetail.body.data.source_kind, 'PRIOR_CARRIER_CLOSE');
  const corrected = {
    ...fresh,
    opening_carry_vnd: 42_000,
    source_reference: 'Corrected closing fixture',
  };
  denied(await post(owner).send(corrected), 409, 'INVALID_STATE_TRANSITION');
  const replacement = { ...corrected, supersedes_draft_id: staleId };
  denied(await post(otherOwner).send(replacement), 404, 'NOT_FOUND');
  denied(
    await post(owner).send({ ...replacement, supersedes_draft_id: id }),
    409,
    'INVALID_STATE_TRANSITION'
  );
  const redraft = await post(owner).send(replacement);
  assert.equal(redraft.status, 201);
  const newId = redraft.body.data.id;
  assert.notEqual(newId, staleId);
  assert.equal(redraft.body.data.source_reference, undefined);
  denied(await post(owner).send(replacement), 409, 'INVALID_STATE_TRANSITION');
  denied(await approveCarry(approver, staleId), 404, 'NOT_FOUND');
  denied(await approveCarry(owner, newId), 403, 'SELF_REVIEW_FORBIDDEN');
  denied(
    await post(owner).send({ ...body, supersedes_draft_id: id }),
    409,
    'INVALID_STATE_TRANSITION'
  );
  const correctedDetail = await getCarry(approver, newId);
  assert.equal(correctedDetail.status, 200);
  assert.equal(correctedDetail.body.data.opening_carry_vnd, 42_000);
  assert.ok(correctedDetail.body.data.source_reference === corrected.source_reference);
  const accepted = await approveCarry(approver, newId);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.data.opening_carry_vnd, 42_000);
  const replacementAudit = await db.auditLog.findMany({
    where: { merchant_id: shop, entity_id: staleId },
  });
  assert.equal(replacementAudit.length, 2);
  assert.ok(
    replacementAudit.some((entry) => entry.action === 'settlement_opening_carry.superseded')
  );
  assert.ok(!JSON.stringify(replacementAudit).includes(corrected.source_reference));

  const newConfirmation = await accountFor(shop);
  const policy = await db.settlementPolicyVersion.findFirstOrThrow({
    where: { merchant_id: shop, carrier_account_id: accountB },
  });
  await db.settlementPolicyVersion.create({
    data: {
      ...policy,
      id: randomUUID(),
      carrier_account_id: newConfirmation,
      effective_to: new Date('2026-11-30Z'),
    },
  });
  await db.settlementPolicyVersion.create({
    data: {
      ...policy,
      id: randomUUID(),
      carrier_account_id: newConfirmation,
      version: 2,
      effective_from: new Date('2026-12-01Z'),
      batch_cutoff_time: '19:00',
    },
  });
  await db.shipment.create({
    data: {
      merchant_id: shop,
      carrier_account_id: newConfirmation,
      order_id: historicalOrder.id,
      order_code: orderCode,
      carrier_code: 'GHN',
      tracking_code: randomUUID(),
      current_status: 'DELIVERED',
      delivered_at: new Date('2026-11-30T03:00:00Z'),
      cod_amount: 125_000n,
    },
  });
  const confirmation = { ...newAccount, carrier_account_id: newConfirmation };
  const missingBeforeDraft = await discover(owner, newConfirmation);
  denied(missingBeforeDraft, 404, 'NOT_FOUND');
  const zero = await post(owner).send(confirmation);
  assert.equal(zero.status, 201);
  assert.equal(zero.body.data.opening_carry_vnd, 0);
  await assert.rejects(
    db.settlementOpeningCarry.update({
      where: { id: zero.body.data.id },
      data: { opening_carry_vnd: 1n },
    }),
    /settlement_opening_carries_source_kind_check/
  );
  const replacementZero = {
    ...confirmation,
    opening_carry_vnd: 0,
    supersedes_draft_id: zero.body.data.id,
  };
  const saved = await post(owner).send(replacementZero);
  assert.equal(saved.status, 201);
  denied(await post(owner).send(replacementZero), 409, 'INVALID_STATE_TRANSITION');
  denied(await getCarry(approver, zero.body.data.id), 404, 'NOT_FOUND');
  denied(await approveCarry(approver, zero.body.data.id), 404, 'NOT_FOUND');
  const recovered = await discover(approver, newConfirmation);
  assert.equal(recovered.status, 200);
  assert.equal(recovered.body.data.id, saved.body.data.id);
  const review = await getCarry(approver, recovered.body.data.id);
  assert.equal(review.body.data.source_kind, newAccount.source_kind);
  assert.equal(review.body.data.source_reference, newAccount.source_reference);
  const confirmed = await approveCarry(approver, recovered.body.data.id);
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.data.opening_carry_vnd, 0);
  denied(await approveCarry(approver, recovered.body.data.id), 409, 'INVALID_STATE_TRANSITION');

  t.mock.method(app.get(SettlementOpeningCarryService), 'detail', async () => {
    throw new Error(body.source_reference);
  });
  const logs: string[] = [];
  t.mock.method(console, 'error', (line: string) => logs.push(line));
  const failedRead = await getCarry(scopedChecker, id);
  denied(failedRead, 500, 'INTERNAL_ERROR');
  assert.ok(!failedRead.text.includes(body.source_reference));
  assert.equal(logs.length, 1);
  assert.ok(!logs[0].includes(body.source_reference));
});

import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { SettlementPolicy, SettlementPolicyResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

type Actor = { id: string; token: string };
type Verb = 'submit' | 'approve' | 'reject';
const runKey = randomUUID().slice(0, 8);
const shop = randomUUID();
const other = randomUUID();
const account = randomUUID();
const secondAccount = randomUUID();
const foreignAccount = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication, db: PrismaService;
let author: Actor, approver: Actor, scopedApprover: Actor, owner: Actor;
let accountant: Actor, otherOwner: Actor;

const base = {
  carrier_account_id: account,
  eligibility_days_after_delivery: 1,
  batch_weekdays: [2, 5],
  batch_cutoff_time: '17:00',
  transfer_lag_business_days: 2,
  source_reference: 'Hop dong GHN 2026, phu luc COD - lien he 0901234567',
  effective_from: '2027-01-01',
  effective_to: '2027-06-30',
};

async function createRole(label: string, codes: string[]) {
  const perms = await db.permission.findMany({ where: { code: { in: codes } } });
  assert.equal(perms.length, codes.length);
  const name = `set01-a2-${label}-${runKey}`;
  const role = await db.role.create({
    data: { merchant_id: shop, name, name_lower: name, is_system: false },
  });
  await db.rolePermission.createMany({
    data: perms.map((p) => ({ role_id: role.id, permission_id: p.id })),
  });
  return role.id;
}

async function session(
  merchant: string,
  role: RoleEnum,
  customRoleId: string | null = null,
  carrierAccounts = ['*']
): Promise<Actor> {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: `SET-01 A2 ${runKey}`,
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
  return { id: user.id, token };
}

const server = () => app.getHttpServer();
async function draft(by: Actor, extra: object = {}): Promise<SettlementPolicy> {
  const res = await request(server())
    .post('/api/v1/policies/settlement')
    .set('Authorization', `Bearer ${by.token}`)
    .send({ ...base, ...extra });
  assert.equal(res.status, 201);
  return (res.body as SettlementPolicyResponse).data;
}

/** Built only when awaited; a string body is sent raw as JSON. */
function act(by: Actor | null, id: string, verb: Verb, body?: object | string) {
  const req = request(server())
    .post(`/api/v1/policies/settlement/${id}/${verb}`)
    .set('x-correlation-id', randomUUID());
  if (by) req.set('Authorization', `Bearer ${by.token}`);
  if (typeof body === 'string') return req.set('Content-Type', 'application/json').send(body);
  return body === undefined ? req : req.send(body);
}

async function pending(overrides: Record<string, unknown> = {}, submitter = author) {
  const d = await draft(author, overrides);
  assert.equal((await act(submitter, d.id, 'submit')).status, 200);
  return d;
}

function fail(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

const statusOf = async (id: string) =>
  (await db.settlementPolicyVersion.findFirstOrThrow({ where: { id, merchant_id: shop } })).status;
const reviewed = { in: ['settlement_policy.approved', 'settlement_policy.rejected'] };
const reviewAudits = (id: string) =>
  db.auditLog.count({ where: { merchant_id: shop, entity_id: id, action: reviewed } });

before(async () => {
  // The .env.example URL only on GitHub Actions (the runner's own database); else fail closed.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  if (!url || !URL.canParse(url))
    throw new Error('[FAIL_CLOSED] Settlement policy review Supertests require a DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { applyBodyParsers } = await import('../body-parsers.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: `SET-01 A2 ${runKey}` })),
  });
  await db.carrierAccount.createMany({
    data: [account, secondAccount, foreignAccount].map((id) => ({
      id,
      merchant_id: id === foreignAccount ? other : shop,
      carrier_code: 'GHN' as const,
      label: `Settlement A2 ${id}`,
      encrypted_credentials: 'fixture',
    })),
  });
  const view = 'reconciliation:view_contract_rates';
  const authorRole = await createRole('author', [view, 'reconciliation:author_rate_policy']);
  const approveRole = await createRole('approver', [view, 'reconciliation:approve_rate_policy']);
  author = await session(shop, 'ACCOUNTANT', authorRole);
  approver = await session(shop, 'ACCOUNTANT', approveRole);
  // D6: granted the second carrier account only.
  scopedApprover = await session(shop, 'ACCOUNTANT', approveRole, [secondAccount]);
  owner = await session(shop, 'OWNER');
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

test('AC-SET-01-07 the author submits and a different user approves, with masked audit rows', async () => {
  const d = await draft(author);
  const sub = await act(author, d.id, 'submit');
  assert.equal(sub.status, 200);
  const { status, submitted_by, submitted_at } = (sub.body as SettlementPolicyResponse).data;
  assert.deepEqual(
    [status, submitted_by, typeof submitted_at],
    ['PENDING_REVIEW', author.id, 'string']
  );
  const ok = await act(approver, d.id, 'approve', {});
  assert.equal(ok.status, 200);
  const approved = (ok.body as SettlementPolicyResponse).data;
  assert.deepEqual(
    [approved.status, approved.reviewed_by, approved.review_note],
    ['APPROVED', approver.id, null]
  );
  const audits = await db.auditLog.findMany({
    where: { merchant_id: shop, entity_type: 'settlement_policy', entity_id: d.id },
    orderBy: { created_at: 'asc' },
  });
  const actions = audits.map((a) => a.action.replace('settlement_policy.', ''));
  assert.deepEqual(actions, ['draft_created', 'submitted', 'approved']);
  assert.equal(audits[2].reason, `correlation_id:${ok.body.meta.correlation_id}`);
  assert.doesNotMatch(JSON.stringify(audits), /0901234567|Hop dong/);
});

test('AC-SET-01-08 a reviewer rejects with a reason kept out of the audit; bad bodies are 400/413/415', async () => {
  const p = await pending({ effective_from: '2028-01-01', effective_to: null });
  for (const body of [{ reason: '   ' }, { reason: 'a'.repeat(501) }, { reason: 'a\nb' }, {}]) {
    fail(await act(approver, p.id, 'reject', body), 400, 'VALIDATION_ERROR');
  }
  const unknown = await act(approver, p.id, 'reject', { reason: 'ok', status: 'APPROVED' });
  fail(unknown, 400, 'VALIDATION_ERROR');
  assert.equal(unknown.body.error.fields[0].field, 'body');
  fail(await act(approver, p.id, 'reject'), 400, 'VALIDATION_ERROR');
  fail(await act(approver, p.id, 'reject', '{bad'), 400, 'VALIDATION_ERROR');
  fail(await act(approver, p.id, 'approve', { note: 'x' }), 400, 'VALIDATION_ERROR');
  const big = `{"reason":"${'x'.repeat(33 * 1024)}"}`;
  fail(await act(approver, p.id, 'reject', big), 413, 'PAYLOAD_TOO_LARGE');
  const text = await act(approver, p.id, 'reject').set('Content-Type', 'text/plain').send('x');
  fail(text, 415, 'UNSUPPORTED_MEDIA_TYPE');
  assert.equal(await statusOf(p.id), 'PENDING_REVIEW');
  const reason = '  Thieu phu luc 0909888777  ';
  const rej = await act(approver, p.id, 'reject', { reason });
  assert.equal(rej.status, 200);
  assert.equal((rej.body as SettlementPolicyResponse).data.status, 'REJECTED');
  assert.equal((rej.body as SettlementPolicyResponse).data.review_note, reason);
  const audit = await db.auditLog.findFirstOrThrow({
    where: { merchant_id: shop, entity_id: p.id, action: 'settlement_policy.rejected' },
  });
  assert.equal((audit.new_value as Record<string, unknown>).reason_present, true);
  assert.doesNotMatch(JSON.stringify(audit), /Thieu phu luc|0909888777|Hop dong/);
});

test('AC-SET-01-09 the author or the submitter cannot approve or reject the version', async () => {
  const own = await draft(owner, { effective_from: '2029-01-01', effective_to: null });
  assert.equal((await act(owner, own.id, 'submit')).status, 200);
  const handed = await pending({ effective_from: '2030-01-01', effective_to: null }, owner);
  for (const id of [own.id, handed.id]) {
    fail(await act(owner, id, 'approve'), 403, 'SELF_REVIEW_FORBIDDEN');
    fail(await act(owner, id, 'reject', { reason: 'Self' }), 403, 'SELF_REVIEW_FORBIDDEN');
    assert.equal(await statusOf(id), 'PENDING_REVIEW');
    assert.equal(await reviewAudits(id), 0);
  }
});

test('AC-SET-01-10 transitions from a wrong or final status are 409 INVALID_STATE_TRANSITION', async () => {
  const d = await draft(author, { effective_from: '2031-01-01', effective_to: '2031-12-31' });
  const r = { reason: 'Sai' };
  fail(await act(approver, d.id, 'approve'), 409, 'INVALID_STATE_TRANSITION');
  fail(await act(approver, d.id, 'reject', r), 409, 'INVALID_STATE_TRANSITION');
  assert.equal((await act(author, d.id, 'submit')).status, 200);
  fail(await act(author, d.id, 'submit'), 409, 'INVALID_STATE_TRANSITION');
  assert.equal((await act(approver, d.id, 'approve')).status, 200);
  fail(await act(approver, d.id, 'approve'), 409, 'INVALID_STATE_TRANSITION');
  fail(await act(approver, d.id, 'reject', r), 409, 'INVALID_STATE_TRANSITION');
});

test('AC-SET-01-11 approved effective ranges of one carrier account never overlap', async () => {
  const approve = async (o: Record<string, unknown>) =>
    act(approver, (await pending(o)).id, 'approve');
  const range = (from: string, to: string | null) => ({ effective_from: from, effective_to: to });
  assert.equal((await approve(range('2032-01-01', '2032-06-30'))).status, 200);
  const touching = await pending(range('2032-06-30', '2032-12-31'));
  fail(await act(approver, touching.id, 'approve'), 409, 'EFFECTIVE_RANGE_OVERLAP');
  assert.equal(await statusOf(touching.id), 'PENDING_REVIEW');
  assert.equal((await approve(range('2032-07-01', null))).status, 200);
  fail(await approve(range('2040-01-01', null)), 409, 'EFFECTIVE_RANGE_OVERLAP');
  const elsewhere = range('2032-01-01', null);
  assert.equal((await approve({ ...elsewhere, carrier_account_id: secondAccount })).status, 200);
});

test('AC-SET-01-12 sessions, grants, other shops and malformed ids on every review route', async () => {
  const d = await draft(author, { effective_from: '2033-01-01', effective_to: null });
  const p = await pending({ effective_from: '2034-01-01', effective_to: null });
  const r = { reason: 'Khong co quyen' };
  for (const [by, id, verb, body, status, code] of [
    [null, d.id, 'submit', undefined, 401, 'UNAUTHENTICATED'],
    [null, p.id, 'approve', undefined, 401, 'UNAUTHENTICATED'],
    [null, p.id, 'reject', r, 401, 'UNAUTHENTICATED'],
    [approver, d.id, 'submit', undefined, 403, 'FORBIDDEN'],
    [accountant, d.id, 'submit', undefined, 403, 'FORBIDDEN'],
    [author, p.id, 'approve', undefined, 403, 'FORBIDDEN'],
    [accountant, p.id, 'reject', r, 403, 'FORBIDDEN'],
  ] as const)
    fail(await act(by, id, verb, body), status, code);
  for (const [verb, id, body] of [
    ['submit', d.id, undefined],
    ['approve', p.id, undefined],
    ['reject', p.id, r],
  ] as const) {
    const foreign = await act(otherOwner, id, verb, body);
    const missing = await act(otherOwner, randomUUID(), verb, body);
    const malformed = await act(otherOwner, 'not-a-uuid', verb, body);
    const undecodable = await act(otherOwner, '%FF', verb, body);
    for (const res of [foreign, missing, malformed, undecodable]) fail(res, 404, 'NOT_FOUND');
    for (const res of [missing, malformed, undecodable])
      assert.deepEqual(res.body.error, foreign.body.error);
  }
  // D6: a version of a carrier account outside the reviewer's grants looks missing.
  fail(await act(scopedApprover, p.id, 'approve'), 404, 'NOT_FOUND');
  assert.equal(await statusOf(d.id), 'DRAFT');
  assert.equal(await statusOf(p.id), 'PENDING_REVIEW');
  assert.equal(await db.settlementPolicyVersion.count({ where: { merchant_id: other } }), 0);
});

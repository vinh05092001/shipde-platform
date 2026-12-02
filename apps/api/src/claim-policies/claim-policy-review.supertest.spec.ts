import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { ClaimPolicyResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { CLAIM_POLICY_REVIEW_BODY_LIMIT } from './claim-policy-body-parser';

type Actor = { id: string; token: string };
const runKey = randomUUID().slice(0, 8),
  shop = randomUUID(),
  other = randomUUID(),
  previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication, db: PrismaService;
let author: Actor, approver: Actor, ownerA: Actor, ownerB: Actor, accountant: Actor;
let otherOwner: Actor;

const base = {
  carrier_code: 'GHN',
  claim_category: 'LOST',
  trigger_event: 'DELIVERED',
  deadline_days: 30,
  evidence_requirements: ['PACKING_PHOTO', 'INVOICE'],
  source_reference: 'Hop dong GHN 2026, dieu 7.2 - lien he 0901234567',
  effective_from: '2026-01-01',
  effective_to: '2026-06-30',
};

async function createRole(label: string, codes: string[]) {
  const perms = await db.permission.findMany({ where: { code: { in: codes } } });
  assert.equal(perms.length, codes.length);
  const name = `clp-a2-${label}-${runKey}`;
  const role = await db.role.create({
    data: { merchant_id: shop, name, name_lower: name.toLowerCase(), is_system: false },
  });
  await db.rolePermission.createMany({
    data: perms.map((p) => ({ role_id: role.id, permission_id: p.id })),
  });
  return role.id;
}

async function createSession(merchant: string, role: RoleEnum, customRoleId?: string) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: `CLP A2 ${runKey}`,
      password_hash: 'fixture',
      role,
      custom_role_id: customRoleId ?? null,
      status: 'active',
      store_scopes: ['*'],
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
async function createDraft(token: string, overrides: Record<string, unknown> = {}) {
  const res = await request(server())
    .post('/api/v1/policies/claims')
    .set('Authorization', `Bearer ${token}`)
    .send({ ...base, ...overrides });
  assert.equal(res.status, 201);
  return (res.body as ClaimPolicyResponse).data;
}

const act = (
  token: string | null,
  id: string,
  verb: 'submit' | 'approve' | 'reject',
  body?: object | string
) => {
  const req = request(server())
    .post(`/api/v1/policies/claims/${id}/${verb}`)
    .set('x-correlation-id', randomUUID());
  if (token !== null) req.set('Authorization', `Bearer ${token}`);
  if (typeof body === 'string') return req.set('Content-Type', 'application/json').send(body);
  return body === undefined ? req : req.send(body);
};

async function createPending(overrides: Record<string, unknown>, submitter = author) {
  const draft = await createDraft(author.token, overrides);
  assert.equal((await act(submitter.token, draft.id, 'submit')).status, 200);
  return draft;
}

const fail = (res: request.Response, status: number, code: string) => {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
  assert.equal(res.headers['cache-control'], 'private, no-store');
};
const statusOf = async (id: string) =>
  (await db.claimPolicyVersion.findFirstOrThrow({ where: { id, merchant_id: shop } })).status;

before(async () => {
  const url =
    previousUrl
      ?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  if (!url || !URL.canParse(url))
    throw new Error('[FAIL_CLOSED] Claim policy review Supertests require a valid DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const [{ AppModule }, { PrismaService }, { RbacService }, { applyBodyParsers }] =
    await Promise.all([
      import('../app.module.js'),
      import('../prisma/prisma.service.js'),
      import('../rbac/rbac.service.js'),
      import('../body-parsers.js'),
    ]);
  app = (
    await Test.createTestingModule({ imports: [AppModule] }).compile()
  ).createNestApplication<NestExpressApplication>();
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: `CLP A2 shop ${runKey}` })),
  });
  const view = 'reconciliation:view_contract_rates';
  const aRole = await createRole('author', [view, 'reconciliation:author_rate_policy']);
  const rRole = await createRole('approver', [view, 'reconciliation:approve_rate_policy']);
  [author, approver, ownerA, ownerB, accountant, otherOwner] = await Promise.all([
    createSession(shop, 'ACCOUNTANT', aRole),
    createSession(shop, 'ACCOUNTANT', rRole),
    createSession(shop, 'OWNER'),
    createSession(shop, 'OWNER'),
    createSession(shop, 'ACCOUNTANT'),
    createSession(other, 'OWNER'),
  ]);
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

test('AC-CLP-01-07 author submits DRAFT and a different approver approves it with masked audit', async () => {
  const draft = await createDraft(author.token, { carrier_code: 'GHTK', claim_category: 'FEE' });
  const sub = await act(author.token, draft.id, 'submit');
  assert.equal(sub.status, 200);
  assert.equal((sub.body as ClaimPolicyResponse).data.status, 'PENDING_REVIEW');
  assert.equal((sub.body as ClaimPolicyResponse).data.submitted_by, author.id);
  const appRes = await act(approver.token, draft.id, 'approve', {});
  assert.equal(appRes.status, 200);
  const data = (appRes.body as ClaimPolicyResponse).data;
  assert.equal(data.status, 'APPROVED');
  assert.equal(data.reviewed_by, approver.id);
  assert.equal(data.review_note, null);
  const audits = await db.auditLog.findMany({
    where: {
      merchant_id: shop,
      entity_type: 'claim_policy',
      entity_id: draft.id,
      action: { in: ['CLAIM_POLICY_SUBMITTED', 'CLAIM_POLICY_APPROVED'] },
    },
    orderBy: { created_at: 'asc' },
  });
  assert.deepEqual(
    audits.map((a) => a.action),
    ['CLAIM_POLICY_SUBMITTED', 'CLAIM_POLICY_APPROVED']
  );
  assert.equal(audits[0].reason, `correlation_id:${sub.body.meta.correlation_id}`);
  assert.equal(audits[1].reason, `correlation_id:${appRes.body.meta.correlation_id}`);
  for (const row of audits)
    assert.doesNotMatch(JSON.stringify(row.new_value), /0901234567|Hop dong/);
});

test('AC-CLP-01-08 reviewer rejects with reason, excludes text from audit, and rejects bad bodies', async () => {
  const p = await createPending({ carrier_code: 'JT', claim_category: 'COD' });
  for (const b of [{ reason: '   ' }, { reason: 'a'.repeat(501) }, { reason: 'a\nb' }]) {
    fail(await act(approver.token, p.id, 'reject', b), 400, 'VALIDATION_ERROR');
  }
  const unknown = await act(approver.token, p.id, 'reject', { reason: 'ok', status: 'APPROVED' });
  fail(unknown, 400, 'VALIDATION_ERROR');
  assert.equal(unknown.body.error.fields[0].field, 'status');
  fail(await act(approver.token, p.id, 'reject', '{bad'), 400, 'VALIDATION_ERROR');
  const tooBig = `{"reason":"${'x'.repeat(CLAIM_POLICY_REVIEW_BODY_LIMIT)}"}`;
  fail(await act(approver.token, p.id, 'reject', tooBig), 413, 'PAYLOAD_TOO_LARGE');
  const reason = '  Thieu dieu khoan 0909888777  ';
  const rej = await act(approver.token, p.id, 'reject', { reason });
  assert.equal(rej.status, 200);
  assert.equal((rej.body as ClaimPolicyResponse).data.status, 'REJECTED');
  assert.equal((rej.body as ClaimPolicyResponse).data.review_note, reason);
  const audit = await db.auditLog.findFirstOrThrow({
    where: { merchant_id: shop, entity_id: p.id, action: 'CLAIM_POLICY_REJECTED' },
  });
  assert.equal((audit.new_value as Record<string, unknown>).reason_present, true);
  assert.doesNotMatch(JSON.stringify(audit.new_value), /Thieu dieu khoan|0909888777|Hop dong/);
});

test('AC-CLP-01-09 author or submitter cannot approve or reject their own policy version', async () => {
  const own = await createDraft(ownerA.token, { carrier_code: 'VIETTEL_POST' });
  assert.equal((await act(ownerA.token, own.id, 'submit')).status, 200);
  const handed = await createPending(
    { carrier_code: 'VIETTEL_POST', claim_category: 'DAMAGED' },
    ownerB
  );
  const reviewActions = ['CLAIM_POLICY_APPROVED', 'CLAIM_POLICY_REJECTED'];
  for (const [actor, id] of [
    [ownerA, own.id],
    [ownerB, handed.id],
  ] as const) {
    fail(await act(actor.token, id, 'approve'), 403, 'SELF_REVIEW_FORBIDDEN');
    fail(await act(actor.token, id, 'reject', { reason: 'Self' }), 403, 'SELF_REVIEW_FORBIDDEN');
    assert.equal(await statusOf(id), 'PENDING_REVIEW');
    assert.equal(
      await db.auditLog.count({
        where: { merchant_id: shop, entity_id: id, action: { in: reviewActions } },
      }),
      0
    );
  }
});

test('AC-CLP-01-10 transitions from wrong or terminal states return 409 INVALID_STATE_TRANSITION', async () => {
  const d = await createDraft(author.token, { carrier_code: 'GHTK', claim_category: 'COD' });
  const r = { reason: 'Invalid' };
  fail(await act(approver.token, d.id, 'approve'), 409, 'INVALID_STATE_TRANSITION');
  fail(await act(approver.token, d.id, 'reject', r), 409, 'INVALID_STATE_TRANSITION');
  assert.equal((await act(author.token, d.id, 'submit')).status, 200);
  fail(await act(author.token, d.id, 'submit'), 409, 'INVALID_STATE_TRANSITION');
  assert.equal((await act(approver.token, d.id, 'approve')).status, 200);
  fail(await act(approver.token, d.id, 'approve'), 409, 'INVALID_STATE_TRANSITION');
  fail(await act(approver.token, d.id, 'reject', r), 409, 'INVALID_STATE_TRANSITION');
});

test('AC-CLP-01-11 approving overlapping effective ranges fails with 409 EFFECTIVE_RANGE_OVERLAP', async () => {
  const ok = async (o: Record<string, unknown>) =>
    assert.equal((await act(approver.token, (await createPending(o)).id, 'approve')).status, 200);
  await ok({ effective_from: '2026-01-01', effective_to: '2026-06-30' });
  const p2 = await createPending({ effective_from: '2026-06-30', effective_to: '2026-12-31' });
  fail(await act(approver.token, p2.id, 'approve'), 409, 'EFFECTIVE_RANGE_OVERLAP');
  assert.equal(await statusOf(p2.id), 'PENDING_REVIEW');
  await ok({ effective_from: '2026-07-01', effective_to: null });
  const p4 = await createPending({ effective_from: '2027-01-01', effective_to: null });
  fail(await act(approver.token, p4.id, 'approve'), 409, 'EFFECTIVE_RANGE_OVERLAP');
  await ok({ claim_category: 'DAMAGED', effective_from: '2026-01-01', effective_to: null });
});

test('AC-CLP-01-12 auth, grants, cross-tenant isolation and malformed ids on every review route', async () => {
  const d = await createDraft(author.token, { carrier_code: 'JT', claim_category: 'FEE' });
  const p = await createPending({ carrier_code: 'JT', claim_category: 'LOST' });
  const r = { reason: 'No access' };
  for (const [tok, id, verb, body, status, code] of [
    [null, d.id, 'submit', undefined, 401, 'UNAUTHENTICATED'],
    [null, p.id, 'approve', undefined, 401, 'UNAUTHENTICATED'],
    [null, p.id, 'reject', r, 401, 'UNAUTHENTICATED'],
    [approver.token, d.id, 'submit', undefined, 403, 'FORBIDDEN'],
    [accountant.token, d.id, 'submit', undefined, 403, 'FORBIDDEN'],
    [author.token, p.id, 'approve', undefined, 403, 'FORBIDDEN'],
    [accountant.token, p.id, 'approve', undefined, 403, 'FORBIDDEN'],
    [author.token, p.id, 'reject', r, 403, 'FORBIDDEN'],
    [accountant.token, p.id, 'reject', r, 403, 'FORBIDDEN'],
  ] as const) {
    fail(await act(tok, id, verb, body), status, code);
  }
  for (const [verb, id, body] of [
    ['submit', d.id, undefined],
    ['approve', p.id, undefined],
    ['reject', p.id, { reason: 'Foreign' }],
  ] as const) {
    const foreign = await act(otherOwner.token, id, verb, body);
    const missing = await act(otherOwner.token, randomUUID(), verb, body);
    const malformed = await act(otherOwner.token, 'not-a-uuid', verb, body);
    for (const res of [foreign, missing, malformed]) fail(res, 404, 'NOT_FOUND');
    assert.deepEqual(missing.body.error, foreign.body.error);
    assert.deepEqual(malformed.body.error, foreign.body.error);
  }
  assert.equal(await statusOf(d.id), 'DRAFT');
  assert.equal(await statusOf(p.id), 'PENDING_REVIEW');
  assert.equal(await db.claimPolicyVersion.count({ where: { merchant_id: other } }), 0);
});

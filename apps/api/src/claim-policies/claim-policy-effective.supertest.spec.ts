import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { ClaimPolicyEffectiveResponse, ClaimPolicyResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

type Actor = { id: string; token: string };
const runKey = randomUUID().slice(0, 8),
  shop = randomUUID(),
  other = randomUUID(),
  previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication, db: PrismaService;
let author: Actor, approver: Actor, accountant: Actor, warehouse: Actor, otherOwner: Actor;

const base = {
  carrier_code: 'GHTK',
  claim_category: 'DAMAGED',
  trigger_event: 'DELIVERED',
  deadline_days: 14,
  evidence_requirements: ['PACKING_VIDEO', 'DELIVERY_PROOF'],
  source_reference: 'Hop dong GHTK 2026, muc 4',
  effective_from: '2026-01-01',
  effective_to: '2026-06-30',
};

async function createRole(label: string, codes: string[]) {
  const perms = await db.permission.findMany({ where: { code: { in: codes } } });
  assert.equal(perms.length, codes.length);
  const name = `clp-a3-${label}-${runKey}`;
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
      full_name: `CLP A3 ${runKey}`,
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
const post = (token: string, path: string, body: object) =>
  request(server())
    .post(`/api/v1/policies/claims${path}`)
    .set('Authorization', `Bearer ${token}`)
    .send(body);

/** A version created by the author, optionally submitted and then approved or rejected. */
async function version(overrides: Record<string, unknown>, until: string) {
  const res = await post(author.token, '', { ...base, ...overrides });
  assert.equal(res.status, 201);
  const { id } = (res.body as ClaimPolicyResponse).data;
  if (until === 'DRAFT') return id;
  assert.equal((await post(author.token, `/${id}/submit`, {})).status, 200);
  if (until === 'APPROVED')
    assert.equal((await post(approver.token, `/${id}/approve`, {})).status, 200);
  if (until === 'REJECTED')
    assert.equal((await post(approver.token, `/${id}/reject`, { reason: 'Sai' })).status, 200);
  return id;
}

const effective = (token: string | null, query: Record<string, string>) => {
  const req = request(server()).get('/api/v1/policies/claims/effective').query(query);
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};

const fail = (res: request.Response, status: number, code: string) => {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
};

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
    throw new Error(
      '[FAIL_CLOSED] Claim policy effective Supertests require a valid DATABASE_URL.'
    );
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
    data: [shop, other].map((id) => ({ id, code: id, name: `CLP A3 shop ${runKey}` })),
  });
  const view = 'reconciliation:view_contract_rates';
  const aRole = await createRole('author', [view, 'reconciliation:author_rate_policy']);
  const rRole = await createRole('approver', [view, 'reconciliation:approve_rate_policy']);
  [author, approver, accountant, warehouse, otherOwner] = await Promise.all([
    createSession(shop, 'ACCOUNTANT', aRole),
    createSession(shop, 'ACCOUNTANT', rRole),
    createSession(shop, 'ACCOUNTANT'),
    createSession(shop, 'WAREHOUSE'),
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

test('AC-CLP-01-20 the approved version covering the day answers; drafts, pending and rejected never do', async () => {
  const first = await version({}, 'APPROVED');
  const second = await version({ effective_from: '2026-07-01', effective_to: null }, 'APPROVED');
  // Unreviewed and rejected versions covering the same days are ignored.
  await version({ effective_from: '2026-03-01', effective_to: null }, 'DRAFT');
  await version({ effective_from: '2026-03-01', effective_to: null }, 'PENDING_REVIEW');
  await version({ effective_from: '2026-03-01', effective_to: null }, 'REJECTED');
  const q = { carrier_code: 'GHTK', claim_category: 'DAMAGED' };
  for (const [on, id] of [
    ['2026-01-01', first],
    ['2026-06-30', first],
    ['2026-07-01', second],
    ['2099-12-31', second],
  ] as const) {
    const res = await effective(approver.token, { ...q, on });
    assert.equal(res.status, 200, on);
    const body = res.body as ClaimPolicyEffectiveResponse;
    assert.equal(body.data.id, id);
    assert.equal(body.data.status, 'APPROVED');
    assert.equal(body.meta.effective_on, on);
    assert.equal(typeof body.meta.correlation_id, 'string');
  }
  // `on` omitted: today in Asia/Ho_Chi_Minh, covered by the open-ended version.
  const today = await effective(accountant.token, q);
  assert.equal(today.status, 200);
  const body = today.body as ClaimPolicyEffectiveResponse;
  assert.equal(body.data.id, second);
  assert.match(body.meta.effective_on, /^\d{4}-\d{2}-\d{2}$/);
});

test('AC-CLP-01-21 no approved version is 422 and a bad query is 400 naming the field', async () => {
  await version({ carrier_code: 'JT', claim_category: 'FEE' }, 'PENDING_REVIEW');
  const q = { carrier_code: 'JT', claim_category: 'FEE', on: '2026-02-01' };
  fail(await effective(approver.token, q), 422, 'RULE_NOT_APPROVED');
  fail(await effective(approver.token, { ...q, on: '2025-12-31' }), 422, 'RULE_NOT_APPROVED');
  for (const [query, field] of [
    [{ ...q, on: '2026-02-30' }, 'on'],
    [{ ...q, merchant_id: other }, 'merchant_id'],
    [{ claim_category: 'FEE' }, 'carrier_code'],
  ] as const) {
    const res = await effective(approver.token, query as Record<string, string>);
    fail(res, 400, 'VALIDATION_ERROR');
    assert.equal(res.body.error.fields[0].field, field);
    assert.doesNotMatch(JSON.stringify(res.body), new RegExp(other));
  }
});

test('AC-CLP-01-22 no session is 401, no view grant is 403, another shop never sees this shop', async () => {
  await version({ carrier_code: 'VIETTEL_POST', claim_category: 'COD' }, 'APPROVED');
  const q = { carrier_code: 'VIETTEL_POST', claim_category: 'COD', on: '2026-02-01' };
  assert.equal((await effective(approver.token, q)).status, 200);
  fail(await effective(null, q), 401, 'UNAUTHENTICATED');
  fail(await effective(warehouse.token, q), 403, 'FORBIDDEN');
  fail(await effective(otherOwner.token, q), 422, 'RULE_NOT_APPROVED');
});

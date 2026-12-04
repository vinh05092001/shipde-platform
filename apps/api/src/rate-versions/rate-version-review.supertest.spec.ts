import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { RateVersion, RateVersionResponse } from '@shipde/contracts';
import { SEED_CARRIER_SERVICES, SEED_CARRIERS } from '@shipde/testkit';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

type Actor = { id: string; token: string };
type Verb = 'submit' | 'approve' | 'reject';
const runKey = randomUUID().slice(0, 8);
const shop = randomUUID();
const other = randomUUID();
const accountA = randomUUID();
const accountB = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let ownerA: Actor, ownerB: Actor, approver: Actor, scopedApprover: Actor;
let accountant: Actor, otherOwner: Actor;

/** GOLD-1 shape; the source text carries a phone-like marker that must stay out of audit. */
const body = {
  carrier_account_id: accountA,
  service_code: 'GHN_STANDARD',
  effective_from: '2027-01-01',
  effective_to: null,
  source_reference: 'Phu luc 2, muc 2.1 - lien he 0901234567',
  volumetric_divisor: 5000,
  weight_rounding_step_g: 500,
  vat_rate_bps: 800,
  prices_include_vat: false,
  vat_rounding: 'HALF_UP',
  zones: [{ zone: 'INTRA_PROVINCE', brackets: [{ up_to_g: 500, fee_vnd: 15000 }] }],
};

async function createRole(label: string, codes: string[]) {
  const perms = await db.permission.findMany({ where: { code: { in: codes } } });
  assert.equal(perms.length, codes.length);
  const name = `rate-03-${label}-${runKey}`;
  const role = await db.role.create({
    data: { merchant_id: shop, name, name_lower: name.toLowerCase(), is_system: false },
  });
  await db.rolePermission.createMany({
    data: perms.map((p) => ({ role_id: role.id, permission_id: p.id })),
  });
  return role.id;
}

async function session(merchant: string, role: RoleEnum, customRoleId?: string, scopes = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: `RATE-03 ${runKey}`,
      password_hash: 'fixture',
      role,
      custom_role_id: customRoleId ?? null,
      status: 'active',
      store_scopes: ['*'],
      carrier_account_scopes: scopes,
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
const act = (token: string | null, id: string, verb: Verb, payload?: object | string) => {
  const req = request(server())
    .post(`/api/v1/rates/versions/${id}/${verb}`)
    .set('x-correlation-id', randomUUID());
  if (token !== null) req.set('Authorization', `Bearer ${token}`);
  if (typeof payload === 'string') return req.set('Content-Type', 'application/json').send(payload);
  return payload === undefined ? req : req.send(payload);
};

async function draft(token: string, overrides: Record<string, unknown> = {}): Promise<RateVersion> {
  const res = await request(server())
    .post('/api/v1/rates/versions')
    .set('Authorization', `Bearer ${token}`)
    .send({ ...body, ...overrides });
  assert.equal(res.status, 201);
  return (res.body as RateVersionResponse).data;
}

async function pending(submitter: Actor = ownerA, overrides: Record<string, unknown> = {}) {
  const version = await draft(ownerA.token, overrides);
  assert.equal((await act(submitter.token, version.id, 'submit')).status, 200);
  return version;
}

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

const statusOf = async (id: string) =>
  (await db.rateContractVersion.findFirstOrThrow({ where: { id, merchant_id: shop } })).status;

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
    !/^postgres(?:ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Rate review Supertests require a PostgreSQL DATABASE_URL.');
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
  // D9: approval needs the GHN services in the live catalog; idempotent with the platform seed.
  const ghn = SEED_CARRIERS.filter((c) => c.code === 'GHN');
  await db.carrier.createMany({
    skipDuplicates: true,
    data: ghn.map((c) => ({
      id: c.id,
      catalogRevision: c.catalog_revision,
      code: c.code,
      name: c.name,
      logoUrl: c.logo_url,
      isActive: c.is_active,
      evidenceLevel: c.evidence_level,
      description: c.description,
    })),
  });
  await db.carrierService.createMany({
    skipDuplicates: true,
    data: SEED_CARRIER_SERVICES.filter((s) => s.carrier_code === 'GHN').map((s) => ({
      id: s.id,
      carrierId: s.carrier_id,
      catalogRevision: s.catalog_revision,
      carrierCode: s.carrier_code,
      code: s.code,
      name: s.name,
      serviceType: s.service_type,
      description: s.description,
      isActive: s.is_active,
      evidenceLevel: s.evidence_level,
      sourceRevision: s.source_revision,
    })),
  });
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: `RATE-03 shop ${runKey}` })),
  });
  await db.carrierAccount.createMany({
    data: [accountA, accountB].map((id) => ({
      id,
      merchant_id: shop,
      carrier_code: 'GHN' as const,
      label: `Rate review fixture ${id}`,
      encrypted_credentials: 'fixture',
    })),
  });
  const view = 'reconciliation:view_contract_rates';
  const checker = await createRole('approver', [view, 'reconciliation:approve_rate_policy']);
  ownerA = await session(shop, 'OWNER');
  ownerB = await session(shop, 'OWNER');
  approver = await session(shop, 'ACCOUNTANT', checker);
  scopedApprover = await session(shop, 'ACCOUNTANT', checker, [accountB]);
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

test('AC-RATE-03-01 the author submits and a different reviewer approves, with masked audit', async () => {
  const version = await draft(ownerA.token);
  const submitted = await act(ownerA.token, version.id, 'submit', {});
  assert.equal(submitted.status, 200);
  assert.equal(submitted.body.data.status, 'PENDING_REVIEW');
  assert.equal(submitted.body.data.submitted_by, ownerA.id);
  const approved = await act(approver.token, version.id, 'approve');
  assert.equal(approved.status, 200);
  assert.equal(approved.headers['cache-control'], 'private, no-store');
  assert.equal(approved.headers.etag, undefined);
  const data = (approved.body as RateVersionResponse).data;
  assert.equal(data.status, 'APPROVED');
  assert.equal(data.reviewed_by, approver.id);
  assert.equal(data.review_note, null);
  assert.deepEqual(data.zones, version.zones, 'the approved rules are the drafted rules');
  const read = await request(server())
    .get(`/api/v1/rates/versions/${version.id}`)
    .set('Authorization', `Bearer ${ownerA.token}`);
  assert.deepEqual(read.body.data, data);
  const audits = await db.auditLog.findMany({
    where: { merchant_id: shop, entity_type: 'rate_contract_version', entity_id: version.id },
  });
  assert.deepEqual(audits.map((a) => a.action).sort(), [
    'rate_version.approved',
    'rate_version.draft_created',
    'rate_version.submitted',
  ]);
  assert.doesNotMatch(JSON.stringify(audits), /0901234567|Phu luc/);
});

test('AC-RATE-03-02 the author or submitter cannot approve or reject their own version', async () => {
  // A catalog service (D9) on a bounded range that ends before 2027-01-01: AC-RATE-03-01 already
  // approved GHN_STANDARD on accountA from 2027-01-01 with no end, AC-RATE-03-06 approves GHN_FAST
  // there, and FEAT-RATE-04 D4 forbids two overlapping APPROVED versions of one service.
  const own = await pending(ownerA, { effective_from: '2026-06-01', effective_to: '2026-12-31' });
  denied(await act(ownerA.token, own.id, 'approve'), 403, 'SELF_REVIEW_FORBIDDEN');
  denied(
    await act(ownerA.token, own.id, 'reject', { reason: 'Tu tu choi' }),
    403,
    'SELF_REVIEW_FORBIDDEN'
  );
  // ownerB did not author it but submitted it, so ownerB is a maker too.
  const submittedByB = await pending(ownerB, { service_code: 'GHN_FAST' });
  denied(await act(ownerB.token, submittedByB.id, 'approve'), 403, 'SELF_REVIEW_FORBIDDEN');
  assert.equal(await statusOf(own.id), 'PENDING_REVIEW');
  assert.equal(await statusOf(submittedByB.id), 'PENDING_REVIEW');
  // An owner who neither authored nor submitted may approve.
  assert.equal((await act(ownerB.token, own.id, 'approve')).status, 200);
});

test('AC-RATE-03-03 grants, states and reject reasons are enforced', async () => {
  const version = await pending();
  denied(await act(null, version.id, 'approve'), 401, 'UNAUTHENTICATED');
  denied(await act(accountant.token, version.id, 'approve'), 403, 'FORBIDDEN');
  denied(await act(approver.token, version.id, 'submit'), 403, 'FORBIDDEN');
  denied(await act(approver.token, version.id, 'approve', { note: 1 }), 400, 'VALIDATION_ERROR');
  denied(
    await act(approver.token, version.id, 'reject', { reason: '  ' }),
    400,
    'VALIDATION_ERROR'
  );
  denied(
    await act(approver.token, version.id, 'reject', '{"reason":"a","reason":"b"}'),
    400,
    'VALIDATION_ERROR'
  );
  const rejected = await act(approver.token, version.id, 'reject', { reason: 'Sai 0901234567' });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.body.data.status, 'REJECTED');
  assert.equal(rejected.body.data.review_note, 'Sai 0901234567');
  const audit = await db.auditLog.findFirstOrThrow({
    where: { merchant_id: shop, entity_id: version.id, action: 'rate_version.rejected' },
  });
  assert.doesNotMatch(JSON.stringify(audit), /0901234567/);
  denied(await act(approver.token, version.id, 'approve'), 409, 'INVALID_STATE_TRANSITION');
  const fresh = await draft(ownerA.token);
  denied(await act(approver.token, fresh.id, 'approve'), 409, 'INVALID_STATE_TRANSITION');
  assert.equal(await statusOf(fresh.id), 'DRAFT');
});

test('AC-RATE-03-04 other shops, other account grants and bad ids see the same 404', async () => {
  const version = await pending();
  const foreign = await act(otherOwner.token, version.id, 'approve');
  denied(foreign, 404, 'NOT_FOUND');
  denied(await act(otherOwner.token, randomUUID(), 'submit'), 404, 'NOT_FOUND');
  denied(await act(scopedApprover.token, version.id, 'approve'), 404, 'NOT_FOUND');
  denied(await act(approver.token, 'not-a-uuid', 'approve'), 404, 'NOT_FOUND');
  denied(await act(approver.token, '%FF', 'approve'), 404, 'NOT_FOUND');
  assert.equal(await statusOf(version.id), 'PENDING_REVIEW');
  const onB = await pending(ownerA, { carrier_account_id: accountB });
  assert.equal((await act(scopedApprover.token, onB.id, 'approve')).status, 200);
});

test('AC-RATE-03-06 approval refuses a service missing from the carrier catalog (D9)', async () => {
  for (const service_code of ['STANDARD', 'GHTK_STANDARD']) {
    const version = await pending(ownerA, { service_code });
    denied(await act(approver.token, version.id, 'approve'), 409, 'SERVICE_NOT_IN_CATALOG');
    assert.equal(await statusOf(version.id), 'PENDING_REVIEW');
    const approvals = await db.auditLog.count({
      where: { merchant_id: shop, entity_id: version.id, action: 'rate_version.approved' },
    });
    assert.equal(approvals, 0);
    const closed = await act(approver.token, version.id, 'reject', { reason: 'Sai ma dich vu' });
    assert.equal(closed.status, 200, 'reject never checks the catalog');
  }
  const listed = await pending(ownerA, { service_code: 'GHN_FAST' });
  assert.equal((await act(approver.token, listed.id, 'approve')).status, 200);
});

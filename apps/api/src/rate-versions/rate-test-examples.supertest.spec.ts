import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { RateTestExampleListResponse, RateVersion } from '@shipde/contracts';
import { SEED_CARRIER_SERVICES, SEED_CARRIERS } from '@shipde/testkit';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

type Actor = { id: string; token: string };
const runKey = randomUUID().slice(0, 8);
const shop = randomUUID();
const other = randomUUID();
const accountA = randomUUID();
const accountB = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let author: Actor, approver: Actor, viewer: Actor, scopedViewer: Actor, otherOwner: Actor;

/** GOLD-1 (FEAT-RATE-02): the rule set the golden examples are computed on. */
const gold1 = {
  carrier_account_id: accountA,
  service_code: 'GHN_STANDARD',
  effective_from: '2027-01-01',
  effective_to: null,
  source_reference: 'Phu luc 2',
  volumetric_divisor: 5000,
  weight_rounding_step_g: 500,
  vat_rate_bps: 800,
  prices_include_vat: false,
  vat_rounding: 'HALF_UP',
  zones: [
    {
      zone: 'INTRA_PROVINCE',
      brackets: [
        { up_to_g: 500, fee_vnd: 15000 },
        { up_to_g: 1000, fee_vnd: 18000 },
        { up_to_g: 2000, fee_vnd: 22000 },
      ],
      extra_step: { step_g: 500, fee_vnd: 2500 },
    },
    {
      zone: 'INTER_REGION',
      brackets: [
        { up_to_g: 500, fee_vnd: 30000 },
        { up_to_g: 1000, fee_vnd: 35000 },
      ],
    },
  ],
};
const gx03 = { name: 'GX-03 0901234567', zone: 'INTRA_PROVINCE', actual_weight_g: 3200 };
const gx04 = { name: 'GX-04', zone: 'INTER_REGION', actual_weight_g: 1400 };

async function createRole(label: string, codes: string[]) {
  const perms = await db.permission.findMany({ where: { code: { in: codes } } });
  assert.equal(perms.length, codes.length);
  const name = `rate-05-${label}-${runKey}`;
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
      full_name: `RATE-05 ${runKey}`,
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
const add = (token: string, id: string, payload: object | string) => {
  const req = request(server())
    .post(`/api/v1/rates/versions/${id}/examples`)
    .set('Authorization', `Bearer ${token}`)
    .set('x-correlation-id', randomUUID());
  if (typeof payload === 'string') return req.set('Content-Type', 'application/json').send(payload);
  return req.send(payload);
};
const list = (token: string, id: string) =>
  request(server())
    .get(`/api/v1/rates/versions/${id}/examples`)
    .set('Authorization', `Bearer ${token}`);
const act = (token: string, id: string, verb: 'submit' | 'approve') =>
  request(server())
    .post(`/api/v1/rates/versions/${id}/${verb}`)
    .set('Authorization', `Bearer ${token}`);

async function draft(): Promise<RateVersion> {
  const res = await request(server())
    .post('/api/v1/rates/versions')
    .set('Authorization', `Bearer ${author.token}`)
    .send(gold1);
  assert.equal(res.status, 201);
  return res.body.data;
}

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

const exampleCount = (id: string) =>
  db.rateTestExample.count({ where: { merchant_id: shop, version_id: id } });

before(async () => {
  // Same database rule as the FEAT-RATE-02/03 suites: DATABASE_URL, or CI's own database only.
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
    throw new Error('[FAIL_CLOSED] Rate example Supertests require a PostgreSQL DATABASE_URL.');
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
  // FEAT-RATE-03 D9: approval needs the GHN services in the live catalog; idempotent with the seed.
  await db.carrier.createMany({
    skipDuplicates: true,
    data: SEED_CARRIERS.filter((c) => c.code === 'GHN').map((c) => ({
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
    data: [shop, other].map((id) => ({ id, code: id, name: `RATE-05 shop ${runKey}` })),
  });
  await db.carrierAccount.createMany({
    data: [accountA, accountB].map((id) => ({
      id,
      merchant_id: shop,
      carrier_code: 'GHN' as const,
      label: `Rate example fixture ${id}`,
      encrypted_credentials: 'fixture',
    })),
  });
  const view = 'reconciliation:view_contract_rates';
  const checker = await createRole('approver', [view, 'reconciliation:approve_rate_policy']);
  const reader = await createRole('viewer', [view]);
  author = await session(shop, 'OWNER');
  approver = await session(shop, 'ACCOUNTANT', checker);
  viewer = await session(shop, 'ACCOUNTANT', reader);
  scopedViewer = await session(shop, 'ACCOUNTANT', reader, [accountB]);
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

test('AC-RATE-05-07 AC-RATE-05-09 an author stores GX-03 and GX-04; a viewer lists them re-run', async () => {
  const version = await draft();
  const first = await add(author.token, version.id, { ...gx03, expected_total_vnd: 31860 });
  assert.equal(first.status, 201);
  assert.equal(first.headers['cache-control'], 'private, no-store');
  assert.equal(first.body.data.passed, true);
  assert.equal(first.body.data.calculation.total_vnd, 31860);
  const second = await add(author.token, version.id, { ...gx04, expected_total_vnd: null });
  assert.equal(second.status, 201);
  assert.equal(second.body.data.calculation.outcome, 'DATA_INCOMPLETE');
  assert.equal(second.body.data.passed, true);
  const wrong = await add(author.token, version.id, {
    name: 'GX-02 wrong',
    zone: 'INTRA_PROVINCE',
    actual_weight_g: 900,
    dimensions_cm: { length: 30, width: 20, height: 10 },
    expected_total_vnd: 23000,
  });
  assert.equal(wrong.body.data.passed, false);

  const listed = await list(viewer.token, version.id);
  assert.equal(listed.status, 200);
  const data = (listed.body as RateTestExampleListResponse).data;
  assert.deepEqual(data.summary, { total: 3, passed: 2, failed: 1 });
  assert.deepEqual(data.items.map((i) => i.example.name).sort(), [
    'GX-02 wrong',
    'GX-03 0901234567',
    'GX-04',
  ]);
  const audits = await db.auditLog.findMany({
    where: { merchant_id: shop, entity_id: version.id, action: 'rate_version.example_added' },
  });
  assert.equal(audits.length, 3);
  assert.doesNotMatch(JSON.stringify(audits), /0901234567/);
});

test('AC-RATE-05-08 invalid bodies are 400, a repeated name and a non-DRAFT are 409', async () => {
  const version = await draft();
  const ok = { ...gx03, expected_total_vnd: 31860 };
  denied(await add(author.token, version.id, { ...ok, evil: 1 }), 400, 'VALIDATION_ERROR');
  denied(await add(author.token, version.id, { ...gx03 }), 400, 'VALIDATION_ERROR');
  denied(
    await add(author.token, version.id, { ...ok, actual_weight_g: 300.5 }),
    400,
    'VALIDATION_ERROR'
  );
  const repeated = `{"name":"a","name":"b","zone":"INTRA_PROVINCE","actual_weight_g":1,"expected_total_vnd":1}`;
  const dupKey = await add(author.token, version.id, repeated);
  denied(dupKey, 400, 'VALIDATION_ERROR');
  assert.deepEqual(dupKey.body.error.fields[0].field, 'body');
  assert.equal(await exampleCount(version.id), 0);
  assert.equal((await add(author.token, version.id, ok)).status, 201);
  denied(await add(author.token, version.id, ok), 409, 'DUPLICATE_EXAMPLE_NAME');
  assert.equal((await act(author.token, version.id, 'submit')).status, 200);
  denied(
    await add(author.token, version.id, { ...ok, name: 'late' }),
    409,
    'INVALID_STATE_TRANSITION'
  );
  assert.equal(await exampleCount(version.id), 1);
});

test('AC-RATE-05-10 approval is blocked while an example fails and allowed when all pass', async () => {
  const failing = await draft();
  await add(author.token, failing.id, { ...gx03, expected_total_vnd: 31860 });
  const bad = await add(author.token, failing.id, { ...gx04, expected_total_vnd: 40000 });
  assert.equal((await act(author.token, failing.id, 'submit')).status, 200);
  const blocked = await act(approver.token, failing.id, 'approve');
  denied(blocked, 409, 'RATE_EXAMPLES_FAILED');
  assert.deepEqual(blocked.body.error.fields, [
    { field: 'examples', code: 'EXPECTATION_MISMATCH', message: bad.body.data.example.id },
  ]);
  const row = await db.rateContractVersion.findFirstOrThrow({
    where: { id: failing.id, merchant_id: shop },
  });
  assert.equal(row.status, 'PENDING_REVIEW');
  assert.equal(
    await db.auditLog.count({ where: { entity_id: failing.id, action: 'rate_version.approved' } }),
    0
  );

  const passing = await draft();
  await add(author.token, passing.id, { ...gx03, expected_total_vnd: 31860 });
  assert.equal((await act(author.token, passing.id, 'submit')).status, 200);
  const approved = await act(approver.token, passing.id, 'approve');
  assert.equal(approved.status, 200);
  assert.equal(approved.body.data.status, 'APPROVED');
  const audit = await db.auditLog.findFirstOrThrow({
    where: { entity_id: passing.id, action: 'rate_version.approved' },
  });
  assert.equal((audit.new_value as Record<string, unknown>).examples_checked, 1);
});

test('AC-RATE-05-11 grants, then the same 404 for foreign, out-of-grant and bad ids', async () => {
  const version = await draft();
  const ok = { ...gx03, expected_total_vnd: 31860 };
  denied(await add(viewer.token, version.id, ok), 403, 'FORBIDDEN');
  denied(await add(otherOwner.token, version.id, { evil: 1 }), 404, 'NOT_FOUND');
  denied(await add(author.token, randomUUID(), { evil: 1 }), 404, 'NOT_FOUND');
  denied(await add(author.token, 'not-a-uuid', ok), 404, 'NOT_FOUND');
  denied(await add(author.token, '%FF', ok), 404, 'NOT_FOUND');
  denied(await list(otherOwner.token, version.id), 404, 'NOT_FOUND');
  denied(await list(scopedViewer.token, version.id), 404, 'NOT_FOUND');
  denied(await list(viewer.token, '%FF'), 404, 'NOT_FOUND');
  assert.equal(await exampleCount(version.id), 0);
});

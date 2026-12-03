import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { RateEffectiveVersionResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const accountA = randomUUID();
const accountB = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let reviewerId: string;
let accountant: string;
let scopedAccountant: string;
let warehouse: string;
let otherOwner: string;

/** A minimal valid draft body (FEAT-RATE-02); only the account, service and range vary here. */
const draft = (effective_from: string, effective_to: string | null, service_code = 'STANDARD') => ({
  carrier_account_id: accountA,
  service_code,
  effective_from,
  effective_to,
  source_reference: 'Phu luc 2, muc 2.1',
  volumetric_divisor: 5000,
  weight_rounding_step_g: 500,
  vat_rate_bps: 800,
  prices_include_vat: false,
  vat_rounding: 'HALF_UP',
  zones: [
    { zone: 'INTRA_PROVINCE', brackets: [{ up_to_g: 500, fee_vnd: 15000 }], extra_step: null },
  ],
});

async function session(merchant: string, role: RoleEnum, carrierScopes: string[] = []) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Effective rate fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      carrier_account_scopes: carrierScopes,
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
  return { token, id: user.id };
}

const server = () => app.getHttpServer();
const create = async (body: object) => {
  const res = await request(server())
    .post('/api/v1/rates/versions')
    .set('Authorization', `Bearer ${owner}`)
    .send(body);
  assert.equal(res.status, 201);
  return res.body.data.id as string;
};
const effective = (token: string | null, query: Record<string, string>) => {
  const req = request(server()).get('/api/v1/rates/versions/effective').query(query);
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};

/**
 * Approval is FEAT-RATE-03's route, not merged on this base; the fixture sets the status directly
 * and fills FEAT-RATE-03's review columns (reviewer distinct from the author) when they exist.
 */
async function approve(id: string) {
  const [{ review }] = await db.$queryRaw<{ review: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
      AND table_name = 'rate_contract_versions' AND column_name = 'reviewed_by') AS review`;
  if (review) {
    await db.$executeRaw`UPDATE rate_contract_versions SET status = 'APPROVED',
      submitted_by = created_by, submitted_at = now(), reviewed_by = ${reviewerId}::uuid,
      reviewed_at = now() WHERE id = ${id}::uuid AND merchant_id = ${shop}::uuid`;
  } else {
    await db.$executeRaw`UPDATE rate_contract_versions SET status = 'APPROVED'
      WHERE id = ${id}::uuid AND merchant_id = ${shop}::uuid`;
  }
}

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

let v1: string;
let v2: string;
let v3: string;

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
    throw new Error('[FAIL_CLOSED] Effective rate Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Effective rate shop' })),
  });
  await db.carrierAccount.createMany({
    data: [accountA, accountB].map((id) => ({
      id,
      merchant_id: shop,
      carrier_code: 'GHN' as const,
      label: `Effective rate fixture ${id}`,
      encrypted_credentials: 'fixture',
    })),
  });
  owner = (await session(shop, 'OWNER')).token;
  const reviewer = await session(shop, 'ACCOUNTANT', ['*']);
  reviewerId = reviewer.id;
  accountant = reviewer.token;
  scopedAccountant = (await session(shop, 'ACCOUNTANT', [accountB])).token;
  warehouse = (await session(shop, 'WAREHOUSE', ['*'])).token;
  otherOwner = (await session(other, 'OWNER')).token;
  v1 = await create(draft('2027-01-01', '2027-06-30'));
  v2 = await create(draft('2027-07-01', null));
  v3 = await create(draft('2027-03-01', '2027-08-31'));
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

const covering = async (query: Record<string, string>) => {
  const res = await effective(accountant, {
    carrier_account_id: accountA,
    service_code: 'STANDARD',
    ...query,
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  return (res.body as RateEffectiveVersionResponse).data;
};

test('AC-RATE-04-01 drafts are never effective; approved versions cover their inclusive range', async () => {
  const before = await covering({ date: '2027-03-15' });
  assert.equal(before.coverage, 'UNCOVERED');
  assert.equal(before.version, null);
  await approve(v1);
  await approve(v2);
  assert.equal((await covering({ date: '2027-01-01' })).version?.id, v1);
  const end = await covering({ date: '2027-06-30' });
  assert.deepEqual(end, {
    carrier_account_id: accountA,
    service_code: 'STANDARD',
    date: '2027-06-30',
    basis: 'DATE',
    coverage: 'COVERED',
    version: { id: v1, version: 1, effective_from: '2027-01-01', effective_to: '2027-06-30' },
  });
  assert.equal((await covering({ date: '2027-07-01' })).version?.id, v2);
  assert.equal((await covering({ date: '2099-12-31' })).version?.id, v2, 'open-ended');
  assert.equal((await covering({ date: '2026-12-31' })).coverage, 'UNCOVERED');
  assert.equal(
    (await covering({ date: '2027-03-15', service_code: 'EXPRESS' })).coverage,
    'UNCOVERED'
  );
});

test('AC-RATE-04-02 an instant is decided on its Vietnam calendar date', async () => {
  const late = await covering({ at: '2027-06-30T16:59:59Z' });
  assert.deepEqual([late.date, late.basis, late.version?.id], ['2027-06-30', 'INSTANT_VN', v1]);
  const midnight = await covering({ at: '2027-06-30T17:00:00Z' });
  assert.deepEqual([midnight.date, midnight.version?.id], ['2027-07-01', v2]);
});

test('AC-RATE-04-04 a second approved version may not overlap an approved range', async () => {
  await assert.rejects(approve(v3));
  const row = await db.rateContractVersion.findFirstOrThrow({
    where: { id: v3, merchant_id: shop },
  });
  assert.equal(row.status, 'DRAFT');
  assert.equal((await covering({ date: '2027-08-01' })).version?.id, v2);
});

test('AC-RATE-04-05 grants, tenants and carrier account scope decide before any coverage', async () => {
  const query = { carrier_account_id: accountA, service_code: 'STANDARD', date: '2027-03-15' };
  denied(await effective(null, query), 401, 'UNAUTHENTICATED');
  denied(await effective(warehouse, { 'SECRET-MARKER': '1' }), 403, 'FORBIDDEN');
  const foreign = await effective(otherOwner, query);
  denied(foreign, 404, 'NOT_FOUND');
  denied(await effective(scopedAccountant, query), 404, 'NOT_FOUND');
  denied(await effective(owner, { ...query, carrier_account_id: randomUUID() }), 404, 'NOT_FOUND');
  assert.deepEqual(
    (await effective(owner, { ...query, carrier_account_id: randomUUID() })).body.error,
    foreign.body.error
  );
  const onB = await effective(scopedAccountant, { ...query, carrier_account_id: accountB });
  assert.equal(onB.status, 200);
  assert.equal(onB.body.data.coverage, 'UNCOVERED');
  const bad = await effective(owner, { ...query, date: '2027-02-30' });
  denied(bad, 400, 'VALIDATION_ERROR');
  assert.deepEqual(bad.body.error.fields, [
    { field: 'date', code: 'INVALID_VALUE', message: 'Kiểm tra trường này' },
  ]);
  // Round-1 review P1s through the real query parser: a bracketed key is 400 on its field, and a
  // valid instant whose Vietnam date is year 10000 is 400 on `at`, never a `+010000-01` date.
  const { date: _date, ...noDate } = query;
  const bracketed = await request(server())
    .get(`/api/v1/rates/versions/effective?${new URLSearchParams(noDate)}&date%5B%5D=2027-01-01`)
    .set('Authorization', `Bearer ${owner}`);
  denied(bracketed, 400, 'VALIDATION_ERROR');
  assert.deepEqual(
    bracketed.body.error.fields.map((f: { field: string }) => f.field),
    ['date']
  );
  const farAt = await effective(owner, { ...noDate, at: '9999-12-31T17:00:00Z' });
  denied(farAt, 400, 'VALIDATION_ERROR');
  assert.deepEqual(
    farAt.body.error.fields.map((f: { field: string }) => f.field),
    ['at']
  );
  // A body sent with the read is drained by the FEAT-RATE-02 reader, never parsed.
  const withBody = await effective(owner, query)
    .set('Content-Type', 'application/json')
    .send('{bad');
  assert.equal(withBody.status, 200);
});

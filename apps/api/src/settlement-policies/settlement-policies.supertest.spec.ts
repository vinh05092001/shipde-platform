import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { SettlementPolicyListResponse, SettlementPolicyResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const account = randomUUID();
const secondAccount = randomUUID();
const foreignAccount = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let finance: string;
let warehouse: string;
let otherOwner: string;

const body = {
  carrier_account_id: account,
  eligibility_days_after_delivery: 1,
  batch_weekdays: [5, 2],
  batch_cutoff_time: '17:00',
  transfer_lag_business_days: 2,
  holidays: ['2027-02-08', '2027-01-01'],
  source_reference: 'Hop dong GHN 2026, phu luc COD - lien he 0901234567',
  effective_from: '2026-12-01',
};

async function session(merchant: string, role: RoleEnum, carrierAccounts: string[] = []) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Settlement policy fixture',
      password_hash: 'fixture',
      role,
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

const server = () => app.getHttpServer();
const post = (token: string, payload: object = body) =>
  request(server())
    .post('/api/v1/policies/settlement')
    .set('Authorization', `Bearer ${token}`)
    .send(payload);
const get = (token: string | null, path = '') => {
  const req = request(server())
    .get(`/api/v1/policies/settlement${path}`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const count = (merchant_id: string) => db.settlementPolicyVersion.count({ where: { merchant_id } });

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
}

before(async () => {
  // GitHub Actions copies .env.example without exporting DATABASE_URL; that database is the
  // runner's own. Anywhere else an injected URL is required, never the shared local database.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  if (!url)
    throw new Error('[FAIL_CLOSED] Settlement policy Supertests require an injected DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { applyBodyParsers } = await import('../body-parsers.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Production order (main.ts): route-scoped readers before the global JSON parser.
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Settlement policy shop' })),
  });
  await db.carrierAccount.createMany({
    data: [
      [account, shop, 'GHN'],
      [secondAccount, shop, 'GHTK'],
      [foreignAccount, other, 'GHN'],
    ].map(([id, merchant_id, carrier_code]) => ({
      id,
      merchant_id,
      carrier_code: carrier_code as 'GHN' | 'GHTK',
      label: `Settlement ${id}`,
      encrypted_credentials: 'fixture',
    })),
  });
  owner = await session(shop, 'OWNER');
  // D5: the accountant (view grant, no author grant) is granted the first carrier account only.
  finance = await session(shop, 'ACCOUNTANT', [account]);
  warehouse = await session(shop, 'WAREHOUSE');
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

test('AC-SET-01-01 an author records consecutive DRAFT versions with a masked audit row', async () => {
  const first = await post(owner);
  assert.equal(first.status, 201);
  const created = (first.body as SettlementPolicyResponse).data;
  assert.equal(created.version, 1);
  assert.equal(created.status, 'DRAFT');
  assert.equal(created.carrier_account_id, account);
  assert.deepEqual(created.batch_weekdays, [2, 5]);
  assert.deepEqual(created.holidays, ['2027-01-01', '2027-02-08']);
  assert.equal(created.effective_from, '2026-12-01');
  assert.equal(created.effective_to, null);
  assert.equal(typeof first.body.meta.correlation_id, 'string');
  const second = await post(owner, { ...body, transfer_lag_business_days: 3 });
  assert.equal(second.status, 201);
  assert.equal(second.body.data.version, 2);

  const audit = await db.auditLog.findFirstOrThrow({
    where: { merchant_id: shop, entity_type: 'settlement_policy', entity_id: created.id },
  });
  assert.equal(audit.action, 'settlement_policy.draft_created');
  assert.equal(audit.reason, `correlation_id:${first.body.meta.correlation_id}`);
  assert.doesNotMatch(JSON.stringify(audit.new_value), /0901234567|Hop dong/);
});

test('AC-SET-01-02 an invalid body or a foreign carrier account creates nothing', async () => {
  const mine = await count(shop);
  const res = await post(owner, { ...body, merchant_id: other });
  denied(res, 400, 'VALIDATION_ERROR');
  assert.equal(res.body.error.fields[0].field, 'body');
  const foreign = await post(owner, { ...body, carrier_account_id: foreignAccount });
  denied(foreign, 400, 'VALIDATION_ERROR');
  assert.deepEqual(foreign.body.error.fields[0], {
    field: 'carrier_account_id',
    code: 'NOT_FOUND',
    message: 'Kiểm tra trường này',
  });
  const missing = await post(owner, { ...body, carrier_account_id: randomUUID() });
  assert.deepEqual(missing.body.error, foreign.body.error);
  assert.equal(await count(shop), mine);
  assert.equal(await count(other), 0);
});

test('AC-SET-01-03 sessions and grants are enforced on every route', async () => {
  denied(await get(null), 401, 'UNAUTHENTICATED');
  denied(
    await request(server()).post('/api/v1/policies/settlement').send(body),
    401,
    'UNAUTHENTICATED'
  );
  denied(await post(finance), 403, 'FORBIDDEN');
  denied(await get(warehouse), 403, 'FORBIDDEN');
  const anyId = (
    await db.settlementPolicyVersion.findFirstOrThrow({ where: { merchant_id: shop } })
  ).id;
  denied(await get(warehouse, `/${anyId}`), 403, 'FORBIDDEN');
  denied(await get(warehouse, '/%FF'), 403, 'FORBIDDEN');
  const read = await get(finance);
  assert.equal(read.status, 200);
});

test('AC-SET-01-04 another shop cannot read, list or create into this shop', async () => {
  const mine = (await db.settlementPolicyVersion.findFirstOrThrow({ where: { merchant_id: shop } }))
    .id;
  const foreign = await get(otherOwner, `/${mine}`);
  denied(foreign, 404, 'NOT_FOUND');
  const missing = await get(otherOwner, `/${randomUUID()}`);
  assert.deepEqual(missing.body.error, foreign.body.error);
  denied(await get(otherOwner, '/not-a-uuid'), 404, 'NOT_FOUND');
  const undecodable = await get(otherOwner, '/%FF');
  denied(undecodable, 404, 'NOT_FOUND');
  assert.deepEqual(undecodable.body.error, foreign.body.error);
  const list = await get(otherOwner, `?carrier_account_id=${account}`);
  assert.equal(list.status, 200);
  assert.deepEqual((list.body as SettlementPolicyListResponse).data, []);
  denied(await post(otherOwner), 400, 'VALIDATION_ERROR');
  const own = await post(otherOwner, { ...body, carrier_account_id: foreignAccount });
  assert.equal(own.status, 201);
  assert.equal(own.body.data.version, 1, 'versions are numbered per shop and account');
  denied(await get(owner, `/${own.body.data.id}`), 404, 'NOT_FOUND');
  assert.equal(await count(shop), 2);
});

test('AC-SET-01-05 list filters by account and grant, orders newest first and validates paging', async () => {
  const outside = await post(owner, { ...body, carrier_account_id: secondAccount });
  const scoped = (await get(finance)).body as SettlementPolicyListResponse;
  assert.ok(scoped.data.length > 0);
  assert.ok(
    scoped.data.every((p) => p.carrier_account_id === account),
    'grant-scoped list'
  );
  denied(await get(finance, `/${outside.body.data.id}`), 404, 'NOT_FOUND');
  const first = await get(owner, `?carrier_account_id=${account}`);
  assert.equal(first.status, 200);
  const rows = (first.body as SettlementPolicyListResponse).data;
  assert.deepEqual(
    rows.map((p) => p.version),
    [2, 1]
  );
  assert.ok(rows.every((p) => p.carrier_account_id === account));
  const page = await get(owner, '?page=2&page_size=1');
  assert.equal(page.body.data.length, 1);
  assert.equal(page.body.meta.page_size, 1);
  denied(await get(owner, '?page_size=201'), 400, 'VALIDATION_ERROR');
  denied(await get(owner, '?carrier_account_id=not-a-uuid'), 400, 'VALIDATION_ERROR');
  const detail = await get(owner, `/${rows[0].id}`);
  assert.equal(detail.status, 200);
  assert.equal((detail.body as SettlementPolicyResponse).data.transfer_lag_business_days, 3);
});

test('AC-SET-01-08 the database refuses a REJECTED version without a review note', async () => {
  const created = await post(owner, { ...body, carrier_account_id: secondAccount });
  assert.equal(created.status, 201);
  const id: string = created.body.data.id;
  const reviewer = randomUUID();
  const reject = (note: string | null) => db.$executeRaw`
    UPDATE settlement_policy_versions
    SET status = 'REJECTED', submitted_by = created_by, submitted_at = now(),
        reviewed_by = ${reviewer}::uuid, reviewed_at = now(), review_note = ${note}
    WHERE id = ${id}::uuid`;
  // A NULL regex result would pass a CHECK; the branch requires the note explicitly.
  await assert.rejects(reject(null), /23514|settlement_policy_versions_review_check/);
  await assert.rejects(reject('   '), /23514|settlement_policy_versions_review_check/);
  assert.equal(await reject('Thieu phu luc'), 1);
});

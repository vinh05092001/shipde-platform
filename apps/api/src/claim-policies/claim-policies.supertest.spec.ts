import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { ClaimPolicyListResponse, ClaimPolicyResponse } from '@shipde/contracts';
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

const body = {
  carrier_code: 'GHN',
  claim_category: 'LOST',
  trigger_event: 'DELIVERED',
  deadline_days: 30,
  evidence_requirements: ['PACKING_PHOTO', 'INVOICE'],
  source_reference: 'Hop dong GHN 2026, dieu 7.2 - lien he 0901234567',
  effective_from: '2026-12-01',
};

async function session(merchant: string, role: RoleEnum) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Claim policy fixture',
      password_hash: 'fixture',
      role,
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
  return token;
}

const server = () => app.getHttpServer();
const post = (token: string, payload: unknown = body) =>
  request(server())
    .post('/api/v1/policies/claims')
    .set('Authorization', `Bearer ${token}`)
    .send(payload);
const get = (token: string | null, path = '') => {
  const req = request(server())
    .get(`/api/v1/policies/claims${path}`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
}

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
  if (!url || !URL.canParse(url))
    throw new Error('[FAIL_CLOSED] Claim policy Supertests require a valid DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Production order (body-parsers.ts): route-scoped readers run before Nest's global JSON parser.
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Claim policy shop' })),
  });
  owner = await session(shop, 'OWNER');
  // ACCOUNTANT is a system role (RoleEnum) that can view contract rates but not author policies.
  accountant = await session(shop, 'ACCOUNTANT');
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

test('AC-CLP-01-01 an author records consecutive DRAFT versions with a masked audit row', async () => {
  const first = await post(owner);
  assert.equal(first.status, 201);
  const created = (first.body as ClaimPolicyResponse).data;
  assert.equal(created.version, 1);
  assert.equal(created.status, 'DRAFT');
  assert.equal(created.effective_from, '2026-12-01');
  assert.equal(created.effective_to, null);
  assert.deepEqual(created.evidence_requirements, ['PACKING_PHOTO', 'INVOICE']);
  assert.equal(typeof first.body.meta.correlation_id, 'string');
  const second = await post(owner, { ...body, deadline_days: 45 });
  assert.equal(second.status, 201);
  assert.equal(second.body.data.version, 2);

  const audit = await db.auditLog.findFirstOrThrow({
    where: { merchant_id: shop, entity_type: 'claim_policy', entity_id: created.id },
  });
  assert.equal(audit.action, 'claim_policy.draft_created');
  assert.equal(audit.reason, `correlation_id:${first.body.meta.correlation_id}`);
  assert.doesNotMatch(JSON.stringify(audit.new_value), /0901234567|Hop dong/);
});

test('AC-CLP-01-02 an invalid body is rejected over HTTP and creates nothing', async () => {
  const before = await db.claimPolicyVersion.count({ where: { merchant_id: shop } });
  const res = await post(owner, { ...body, merchant_id: other });
  denied(res, 400, 'VALIDATION_ERROR');
  assert.equal(res.body.error.fields[0].field, 'merchant_id');
  assert.equal(await db.claimPolicyVersion.count({ where: { merchant_id: shop } }), before);
  assert.equal(await db.claimPolicyVersion.count({ where: { merchant_id: other } }), 0);
});

test('AC-CLP-01-03 sessions and grants are enforced on every route', async () => {
  denied(await get(null), 401, 'UNAUTHENTICATED');
  denied(
    await request(server()).post('/api/v1/policies/claims').send(body),
    401,
    'UNAUTHENTICATED'
  );
  denied(await post(accountant), 403, 'FORBIDDEN');
  denied(await get(warehouse), 403, 'FORBIDDEN');
  const anyId = (await db.claimPolicyVersion.findFirstOrThrow({ where: { merchant_id: shop } })).id;
  denied(await get(warehouse, `/${anyId}`), 403, 'FORBIDDEN');
  const read = await get(accountant);
  assert.equal(read.status, 200);
});

test('AC-CLP-01-04 another shop cannot read, list or create into this shop', async () => {
  const mine = (await db.claimPolicyVersion.findFirstOrThrow({ where: { merchant_id: shop } })).id;
  const foreign = await get(otherOwner, `/${mine}`);
  denied(foreign, 404, 'NOT_FOUND');
  const missing = await get(otherOwner, `/${randomUUID()}`);
  assert.deepEqual(missing.body.error, foreign.body.error);
  denied(await get(otherOwner, '/not-a-uuid'), 404, 'NOT_FOUND');
  const list = await get(otherOwner);
  assert.equal(list.status, 200);
  assert.deepEqual((list.body as ClaimPolicyListResponse).data, []);
  const own = await post(otherOwner);
  assert.equal(own.status, 201);
  assert.equal(own.body.data.version, 1, 'versions are numbered per shop');
  const read = await get(owner, `/${own.body.data.id}`);
  denied(read, 404, 'NOT_FOUND');
});

test('AC-CLP-01-05 list filters, orders newest version first and validates paging', async () => {
  await post(owner, { ...body, carrier_code: 'GHTK', claim_category: 'DAMAGED' });
  const ghn = await get(owner, '?carrier_code=GHN&claim_category=LOST');
  assert.equal(ghn.status, 200);
  const versions = (ghn.body as ClaimPolicyListResponse).data.map((p) => p.version);
  assert.deepEqual(versions, [2, 1]);
  const page = await get(owner, '?page=2&page_size=1');
  assert.equal(page.body.data.length, 1);
  assert.equal(page.body.meta.page_size, 1);
  denied(await get(owner, '?page_size=201'), 400, 'VALIDATION_ERROR');
  denied(await get(owner, '?carrier_code=UNKNOWN'), 400, 'VALIDATION_ERROR');
  const detail = await get(owner, `/${ghn.body.data[0].id}`);
  assert.equal(detail.status, 200);
  assert.equal((detail.body as ClaimPolicyResponse).data.deadline_days, 45);
});

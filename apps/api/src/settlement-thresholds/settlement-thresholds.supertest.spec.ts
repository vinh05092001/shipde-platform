import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type {
  SettlementThresholdListResponse,
  SettlementThresholdResponse,
} from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const PATH = '/api/v1/policies/settlement-thresholds';
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let accountant: string;
let warehouse: string;
let scoped: string;
let otherOwner: string;
let accountA: string;
let accountB: string;
let otherAccount: string;

const body = (carrier_account_id: string, minimum_remittance_vnd = 500000) => ({
  carrier_account_id,
  minimum_remittance_vnd,
  source_reference: 'Hop dong GHN 2026, phu luc COD - lien he 0901234567',
  effective_from: '2026-12-01',
});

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

const server = () => app.getHttpServer();
const post = (token: string, payload: object) =>
  request(server()).post(PATH).set('Authorization', `Bearer ${token}`).send(payload);
const postRaw = (token: string, text: string) =>
  request(server())
    .post(PATH)
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/json')
    .send(text);
const get = (token: string | null, query = '') => {
  const req = request(server()).get(`${PATH}${query}`).set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const count = (merchant: string) =>
  db.settlementThresholdVersion.count({ where: { merchant_id: merchant } });

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
  assert.equal(res.headers['cache-control'], 'private, no-store');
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
    throw new Error('[FAIL_CLOSED] Settlement threshold Supertests require a PostgreSQL URL.');
  if (parsed.pathname.replace(/^\//, '') === '')
    throw new Error('[FAIL_CLOSED] Settlement threshold Supertests require a database name.');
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
  // ACCOUNTANT is a system role (RoleEnum) that views contract rates but cannot author policies.
  accountant = await session(shop, 'ACCOUNTANT');
  scoped = await session(shop, 'ACCOUNTANT', [accountA]);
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

test('AC-SET-02-01 an author records consecutive DRAFT versions with a masked audit row', async () => {
  const first = await post(owner, body(accountA));
  assert.equal(first.status, 201);
  assert.equal(first.headers['cache-control'], 'private, no-store');
  const created = (first.body as SettlementThresholdResponse).data;
  assert.equal(created.version, 1);
  assert.equal(created.status, 'DRAFT');
  assert.equal(created.minimum_remittance_vnd, 500000);
  assert.equal(created.effective_from, '2026-12-01');
  const second = await post(owner, body(accountA, 1_000_000_000_000));
  assert.equal(second.status, 201);
  assert.equal(second.body.data.version, 2);
  assert.equal(second.body.data.minimum_remittance_vnd, 1_000_000_000_000);
  const audit = await db.auditLog.findFirstOrThrow({
    where: { merchant_id: shop, entity_type: 'settlement_threshold', entity_id: created.id },
  });
  assert.equal(audit.action, 'settlement_threshold.draft_created');
  assert.doesNotMatch(JSON.stringify(audit.new_value), /0901234567|Hop dong/);
});

test('AC-SET-02-02 invalid, foreign or non-integer bodies are rejected and write nothing', async () => {
  const before = await count(shop);
  const unknown = await post(owner, { ...body(accountA), merchant_id: other });
  denied(unknown, 400, 'VALIDATION_ERROR');
  assert.equal(unknown.body.error.fields[0].field, 'merchant_id');
  const foreign = await post(owner, body(otherAccount));
  denied(foreign, 400, 'VALIDATION_ERROR');
  const missing = await post(owner, body(randomUUID()));
  assert.deepEqual(missing.body.error, foreign.body.error, 'foreign and unknown look the same');
  const fraction = JSON.stringify(body(accountA)).replace(
    '"minimum_remittance_vnd":500000',
    '"minimum_remittance_vnd":500000.0'
  );
  denied(await postRaw(owner, fraction), 400, 'VALIDATION_ERROR');
  const repeated = JSON.stringify(body(accountA)).replace('{', '{"minimum_remittance_vnd":1,');
  const twice = await postRaw(owner, repeated);
  denied(twice, 400, 'VALIDATION_ERROR');
  assert.equal(twice.body.error.fields[0].field, 'minimum_remittance_vnd');
  denied(await postRaw(owner, '{"a":'), 400, 'VALIDATION_ERROR');
  assert.equal(await count(shop), before);
  assert.equal(await count(other), 0);
});

test('AC-SET-02-03 sessions and grants are enforced on both routes', async () => {
  denied(await get(null), 401, 'UNAUTHENTICATED');
  denied(await request(server()).post(PATH).send(body(accountA)), 401, 'UNAUTHENTICATED');
  denied(await post(accountant, body(accountA)), 403, 'FORBIDDEN');
  denied(await get(warehouse), 403, 'FORBIDDEN');
  assert.equal((await get(accountant)).status, 200);
});

test('AC-SET-02-04 another shop cannot read or write this shop’s thresholds', async () => {
  const list = await get(otherOwner);
  assert.equal(list.status, 200);
  assert.deepEqual((list.body as SettlementThresholdListResponse).data, []);
  const own = await post(otherOwner, body(otherAccount));
  assert.equal(own.status, 201);
  assert.equal(own.body.data.version, 1, 'versions are numbered per account');
  const mine = await get(owner, `?carrier_account_id=${otherAccount}`);
  assert.deepEqual(mine.body.data, []);
  denied(await post(otherOwner, body(accountA)), 400, 'VALIDATION_ERROR');
});

test('AC-SET-02-05 list filters by account and grants, newest first, with bounded paging', async () => {
  await post(owner, body(accountB, 300000));
  const a = await get(owner, `?carrier_account_id=${accountA}`);
  assert.equal(a.status, 200);
  assert.deepEqual(
    (a.body as SettlementThresholdListResponse).data.map((t) => t.version),
    [2, 1]
  );
  const granted = await get(scoped);
  assert.ok(granted.body.data.length > 0);
  assert.ok(
    (granted.body as SettlementThresholdListResponse).data.every(
      (t) => t.carrier_account_id === accountA
    ),
    'a reader granted one account sees only that account'
  );
  const page = await get(owner, '?page=2&page_size=1');
  assert.equal(page.body.data.length, 1);
  assert.deepEqual(page.body.meta.page, 2);
  denied(await get(owner, '?page_size=201'), 400, 'VALIDATION_ERROR');
  denied(await get(owner, '?carrier_account_id=nope'), 400, 'VALIDATION_ERROR');
  denied(await get(owner).send({ a: 1 }), 400, 'VALIDATION_ERROR');
});

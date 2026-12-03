import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { RateVersionResponse } from '@shipde/contracts';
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
let accountant: string;
let scopedAccountant: string;
let warehouse: string;
let otherOwner: string;

/** GOLD-1 of the Work Item; the source text carries a phone-like marker that must stay out of audit. */
const body = {
  carrier_account_id: accountA,
  service_code: 'STANDARD',
  effective_from: '2027-01-01',
  effective_to: null,
  source_reference: 'Phu luc 2, trang 3, muc 2.1 - lien he 0901234567',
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
      extra_step: null,
    },
  ],
};

async function session(merchant: string, role: RoleEnum, carrierScopes: string[] = []) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Rate version fixture',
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
  return token;
}

const server = () => app.getHttpServer();
const post = (token: string, payload: object | string = body, correlation = randomUUID()) => {
  const req = request(server())
    .post('/api/v1/rates/versions')
    .set('Authorization', `Bearer ${token}`)
    .set('x-correlation-id', correlation);
  return typeof payload === 'string'
    ? req.set('Content-Type', 'application/json').send(payload)
    : req.send(payload);
};
const get = (token: string | null, id: string) => {
  const req = request(server()).get(`/api/v1/rates/versions/${id}`);
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

const countRows = (merchant: string) =>
  db.rateContractVersion.count({ where: { merchant_id: merchant } });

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
    throw new Error('[FAIL_CLOSED] Rate version Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Rate version shop' })),
  });
  await db.carrierAccount.createMany({
    data: [accountA, accountB].map((id) => ({
      id,
      merchant_id: shop,
      carrier_code: 'GHN' as const,
      label: `Rate fixture ${id}`,
      encrypted_credentials: 'fixture',
    })),
  });
  owner = await session(shop, 'OWNER');
  // ACCOUNTANT is a system role (RoleEnum) that can view contract rates but not author them.
  accountant = await session(shop, 'ACCOUNTANT', ['*']);
  scopedAccountant = await session(shop, 'ACCOUNTANT', [accountB]);
  warehouse = await session(shop, 'WAREHOUSE', ['*']);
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

test('AC-RATE-02-01 an author records consecutive DRAFT versions that read back exactly', async () => {
  const correlation = randomUUID();
  const first = await post(owner, body, correlation);
  assert.equal(first.status, 201);
  assert.equal(first.headers['cache-control'], 'private, no-store');
  const created = (first.body as RateVersionResponse).data;
  assert.equal(created.version, 1);
  assert.equal(created.status, 'DRAFT');
  assert.deepEqual(created.zones, body.zones);
  assert.equal(first.body.meta.correlation_id, correlation);
  const second = await post(owner);
  assert.equal(second.body.data.version, 2);
  const express = await post(owner, { ...body, service_code: 'EXPRESS' });
  assert.equal(express.body.data.version, 1, 'versions are numbered per account and service');

  const read = await get(owner, created.id);
  assert.equal(read.status, 200);
  assert.equal(read.headers.etag, undefined);
  assert.deepEqual(read.body.data, created);
  const rules = await db.rateRule.findMany({
    where: { merchant_id: shop, version_id: created.id },
  });
  assert.equal(rules.length, 5);
  const audit = await db.auditLog.findFirstOrThrow({
    where: { merchant_id: shop, entity_type: 'rate_contract_version', entity_id: created.id },
  });
  assert.equal(audit.action, 'rate_version.draft_created');
  assert.equal(audit.reason, `correlation_id:${correlation}`);
  assert.doesNotMatch(JSON.stringify(audit.new_value), /0901234567|Phu luc/);
});

test('AC-RATE-02-02 an invalid body is rejected over HTTP and creates nothing', async () => {
  const before = await countRows(shop);
  const unknownKey = await post(owner, { ...body, merchant_id: other });
  denied(unknownKey, 400, 'VALIDATION_ERROR');
  assert.equal(unknownKey.body.error.fields[0].field, 'body');
  assert.equal(unknownKey.body.error.fields[0].code, 'UNKNOWN_FIELD');
  const text = JSON.stringify(body);
  const decimal = await post(
    owner,
    text.replace('"fee_vnd":15000', '"fee_vnd":15000.0000000000001')
  );
  denied(decimal, 400, 'VALIDATION_ERROR');
  assert.equal(decimal.body.error.fields[0].field, 'zones[0].brackets[0].fee_vnd');
  const repeated = await post(
    owner,
    text.replace('{"carrier_account_id"', '{"vat_rate_bps":0,"carrier_account_id"')
  );
  denied(repeated, 400, 'VALIDATION_ERROR');
  assert.deepEqual(repeated.body.error.fields[0].field, 'vat_rate_bps');
  const repeatedFee = await post(
    owner,
    text.replace('"fee_vnd":15000', '"fee_vnd":1,"fee_vnd":15000')
  );
  denied(repeatedFee, 400, 'VALIDATION_ERROR');
  assert.equal(repeatedFee.body.error.fields[0].field, 'zones[0].brackets[0].fee_vnd');
  assert.equal(repeatedFee.body.error.fields[0].code, 'DUPLICATE_KEY');
  const hidden = await post(
    owner,
    text.replace('{"carrier_account_id"', '{"private_note":1,"private_note":2,"carrier_account_id"')
  );
  denied(hidden, 400, 'VALIDATION_ERROR');
  assert.deepEqual(
    [hidden.body.error.fields[0].field, hidden.body.error.fields[0].code],
    ['body', 'DUPLICATE_KEY']
  );
  assert.doesNotMatch(hidden.text, /private_note/);
  denied(await post(owner, `{"pad":"${'x'.repeat(40 * 1024)}"}`), 413, 'PAYLOAD_TOO_LARGE');
  assert.equal(await countRows(shop), before);
  assert.equal(await countRows(other), 0);
});

test('AC-RATE-02-01 an absolute-form create target keeps its body', async () => {
  // supertest always sends origin-form, so the request line is written with node:http.
  // The Express instance is the request listener; a bare server() wrapper would never answer.
  const listener = http.createServer(app.getHttpAdapter().getInstance());
  await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done));
  try {
    const { port } = listener.address() as AddressInfo;
    const payload = JSON.stringify({ ...body, service_code: 'ABSOLUTE' });
    const headers = { Authorization: `Bearer ${owner}`, 'Content-Type': 'application/json' };
    const path = 'http://shipde.test/api/v1/rates/versions';
    const answer = await new Promise<{ status: number; text: string }>((done, fail) => {
      const req = http.request(
        { host: '127.0.0.1', port, method: 'POST', path, headers },
        (res) => {
          let text = '';
          res.on('data', (chunk) => (text += chunk));
          res.on('end', () => done({ status: res.statusCode ?? 0, text }));
        }
      );
      req.on('error', fail);
      req.end(payload);
    });
    assert.equal(answer.status, 201);
    assert.equal(JSON.parse(answer.text).data.service_code, 'ABSOLUTE');
  } finally {
    await new Promise((done) => listener.close(done));
  }
});

test('AC-RATE-02-03 sessions and grants are enforced on every route', async () => {
  const id = (await db.rateContractVersion.findFirstOrThrow({ where: { merchant_id: shop } })).id;
  denied(await get(null, id), 401, 'UNAUTHENTICATED');
  denied(await request(server()).post('/api/v1/rates/versions').send(body), 401, 'UNAUTHENTICATED');
  denied(await post(accountant), 403, 'FORBIDDEN');
  denied(await get(warehouse, id), 403, 'FORBIDDEN');
  assert.equal((await get(accountant, id)).status, 200);
});

test('AC-RATE-02-04 other shops and other carrier account grants see the same 404', async () => {
  const mine = (await db.rateContractVersion.findFirstOrThrow({ where: { merchant_id: shop } })).id;
  const foreign = await get(otherOwner, mine);
  denied(foreign, 404, 'NOT_FOUND');
  assert.deepEqual((await get(otherOwner, randomUUID())).body.error, foreign.body.error);
  denied(await get(owner, 'not-a-uuid'), 404, 'NOT_FOUND');
  denied(await get(owner, '%FF'), 404, 'NOT_FOUND');
  // Another shop cannot write into this shop's carrier account.
  denied(await post(otherOwner), 404, 'NOT_FOUND');
  assert.equal(await countRows(other), 0);
  // An accountant granted account B only cannot read account A's versions.
  denied(await get(scopedAccountant, mine), 404, 'NOT_FOUND');
  const onB = await post(owner, { ...body, carrier_account_id: accountB });
  assert.equal(onB.status, 201);
  assert.equal((await get(scopedAccountant, onB.body.data.id)).status, 200);
});

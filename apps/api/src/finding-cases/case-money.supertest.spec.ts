import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { FindingCaseResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let scoped: string;
let warehouseRole: string;
let otherOwner: string;
const findings: Record<string, string> = {};

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Case money fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes,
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
  return { token, sid };
}

async function warehouse(merchant: string, code: string) {
  const at = { contact_name: 'F', contact_phone: '0', address_line: 'F', district: 'F', city: 'F' };
  const row = await db.warehouse.create({
    data: { merchant_id: merchant, code, name: code, ...at, address_json: {} },
  });
  return row.id;
}

/** A shipment and one D1 finding on it, stored at warehouse `ref`. */
async function finding(merchant: string, key: string, ref: string | null) {
  const account = await db.carrierAccount.create({
    data: { merchant_id: merchant, carrier_code: 'GHN', label: key, encrypted_credentials: 'x' },
  });
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: `${key}-${randomUUID()}`,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: new Date(),
    },
  });
  const tracking_code = `CAS${randomUUID().replaceAll('-', '').toUpperCase()}`;
  const shipment = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: account.id,
      tracking_code,
      warehouse_id: ref,
      current_status: 'DELIVERED',
    },
  });
  const row = await db.discrepancy.create({
    data: {
      merchant_id: merchant,
      shipment_id: shipment.id,
      tracking_code,
      warehouse_id: ref,
      type: 'D1_WEIGHT',
      amount: 125000n,
    },
  });
  findings[key] = row.id;
}

const plain = (method: 'get' | 'post', token: string, id: string) =>
  request(app.getHttpServer())
    [method](`/api/v1/findings/${id}/case`)
    .set('Authorization', `Bearer ${token}`);
const open = (token: string, id: string) => plain('post', token, id);
const money = (token: string | null, id: string, body: unknown, type = 'application/json') => {
  const req = request(app.getHttpServer())
    .patch(`/api/v1/findings/${id}/case/money`)
    .set('x-correlation-id', randomUUID())
    .set('Content-Type', type)
    .send(typeof body === 'string' ? body : JSON.stringify(body));
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

async function audits(key: string) {
  const rows = await db.auditLog.findMany({
    where: { merchant_id: shop, action: 'finding_case.money_recorded' },
    orderBy: { created_at: 'asc' },
  });
  return rows.filter((r) => (r.new_value as { finding_id?: string }).finding_id === findings[key]);
}

const levels = (key: string, merchant = shop) =>
  db.findingCase
    .findFirstOrThrow({ where: { merchant_id: merchant, discrepancy_id: findings[key] } })
    .then((r) => [r.verified_vnd, r.accepted_vnd, r.received_vnd]);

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
    !url ||
    !parsed ||
    !/^postgres(?:ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Case money Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Production order (body-parsers.ts): route-scoped guards run before Nest's global JSON parser.
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Case money shop' })),
  });
  const grantedCode = `WH-A-${shop.slice(0, 8)}`;
  const granted = await warehouse(shop, grantedCode);
  const hidden = await warehouse(shop, `WH-B-${shop.slice(0, 8)}`);
  owner = (await session(shop, 'OWNER')).token;
  // ACCOUNTANT holds reconciliation:run_review_audit; this one is granted the first warehouse only.
  scoped = (await session(shop, 'ACCOUNTANT', [granted])).token;
  // WAREHOUSE does not hold reconciliation:run_review_audit.
  warehouseRole = (await session(shop, 'WAREHOUSE')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  await finding(shop, 'first', grantedCode);
  await finding(shop, 'raced', granted);
  await finding(shop, 'closed', granted);
  await finding(shop, 'unopened', granted);
  await finding(shop, 'elsewhere', hidden);
  await finding(other, 'foreign', null);
  for (const key of ['first', 'raced', 'closed', 'elsewhere']) await open(owner, findings[key]);
  await open(otherOwner, findings.foreign);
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

test('AC-CAS-02-01 a level is recorded on its own and read back; the others stay separate', async () => {
  const res = await money(scoped, findings.first, { verified_vnd: 120000 });
  assert.equal(res.status, 200);
  assert.equal(res.headers.etag, undefined);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  const data = (res.body as FindingCaseResponse).data;
  assert.deepEqual(
    [data.suspected_vnd, data.verified_vnd, data.accepted_vnd, data.received_vnd],
    [125000, 120000, null, null]
  );
  const both = await money(owner, findings.first, { accepted_vnd: 100000, verified_vnd: 0 });
  const after = (both.body as FindingCaseResponse).data;
  assert.deepEqual([after.verified_vnd, after.accepted_vnd, after.received_vnd], [0, 100000, null]);
  const back = await plain('get', scoped, findings.first);
  assert.deepEqual((back.body as FindingCaseResponse).data, after);
  const rows = await audits('first');
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].old_value, { finding_id: findings.first, verified_vnd: null });
  assert.deepEqual(rows[0].new_value, { finding_id: findings.first, verified_vnd: 120000 });
  assert.deepEqual(rows[1].new_value, {
    finding_id: findings.first,
    verified_vnd: 0,
    accepted_vnd: 100000,
  });
  assert.equal(rows[0].reason, null);
});

test('AC-CAS-02-02 an unchanged request writes nothing; concurrent levels both apply', async () => {
  const count = (await audits('first')).length;
  const same = await money(owner, findings.first, { accepted_vnd: 100000 });
  assert.equal(same.status, 200);
  assert.equal((await audits('first')).length, count);
  const raced = await Promise.all([
    money(owner, findings.raced, { verified_vnd: 7000 }),
    money(scoped, findings.raced, { accepted_vnd: 6000 }),
  ]);
  assert.ok(raced.every((r) => r.status === 200));
  assert.deepEqual(await levels('raced'), [7000n, 6000n, null]);
  assert.equal((await audits('raced')).length, 2);
});

test('AC-CAS-02-03 closed, unopened, out of scope, foreign, no session and no permission', async () => {
  await db.findingCase.updateMany({
    where: { merchant_id: shop, discrepancy_id: findings.closed },
    data: { status: 'DISMISSED' },
  });
  const one = { verified_vnd: 1 };
  denied(await money(owner, findings.closed, one), 409, 'CASE_CLOSED');
  denied(await money(owner, findings.unopened, one), 404, 'CASE_NOT_OPENED');
  denied(await money(scoped, findings.elsewhere, one), 404, 'RESOURCE_NOT_FOUND');
  denied(await money(otherOwner, findings.first, one), 404, 'RESOURCE_NOT_FOUND');
  denied(await money(owner, findings.foreign, one), 404, 'RESOURCE_NOT_FOUND');
  denied(await money(owner, randomUUID(), one), 404, 'RESOURCE_NOT_FOUND');
  const malformed = await money(owner, '%FF', one);
  denied(malformed, 404, 'RESOURCE_NOT_FOUND');
  assert.doesNotMatch(malformed.text, /%FF|\\xff/i);
  denied(await money(null, findings.first, one), 401, 'UNAUTHENTICATED');
  denied(await money(warehouseRole, findings.first, one), 403, 'FORBIDDEN');
  // D4: the body is validated after the route guards, so a refused body still gets 401/403 first.
  const big = `{"verified_vnd":1${' '.repeat(2000)}}`;
  for (const [body, type] of [
    ['{"verified_vnd":', 'application/json'],
    ['{"verified_vnd":1,"verified_vnd":2}', 'application/json'],
    ['{"verified_vnd":1}', 'text/plain'],
    [big, 'application/json'],
  ]) {
    denied(await money(null, findings.first, body, type), 401, 'UNAUTHENTICATED');
    denied(await money(warehouseRole, findings.first, body, type), 403, 'FORBIDDEN');
  }
  assert.deepEqual(await levels('foreign', other), [null, null, null]);
  assert.deepEqual(await levels('closed'), [null, null, null]);
  assert.deepEqual(await levels('elsewhere'), [null, null, null]);
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await money(ended.token, findings.first, one);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});

test('AC-CAS-02-04 only strict integer VND bodies are accepted; nothing is echoed', async () => {
  for (const [body, field, code] of [
    ['{"verified_vnd":1.0}', 'verified_vnd', 'INVALID_AMOUNT'],
    ['{"verified_vnd":1e3}', 'verified_vnd', 'INVALID_AMOUNT'],
    ['{"verified_vnd":9007199254740993}', 'verified_vnd', 'INVALID_AMOUNT'],
    ['{"verified_vnd":"5"}', 'verified_vnd', 'INVALID_AMOUNT'],
    ['{"suspected_vnd":1}', 'body', 'NOT_ALLOWED'],
    // D9 (BR-BNK-04): received needs bank/payment evidence, so it is never taken on a person's word.
    ['{"received_vnd":5000}', 'received_vnd', 'EVIDENCE_REQUIRED'],
    ['{"verified_vnd":1,"received_vnd":0}', 'received_vnd', 'EVIDENCE_REQUIRED'],
    ['{"0912345678":1,"verified_vnd":2}', 'body', 'NOT_ALLOWED'],
    ['{}', 'body', 'REQUIRED'],
    ['{"verified_vnd":1,"verified_vnd":2}', 'body', 'INVALID_JSON'],
    ['{"verified_vnd":', 'body', 'INVALID_JSON'],
  ]) {
    const res = await money(owner, findings.first, body);
    denied(res, 400, 'VALIDATION_ERROR');
    const [first] = res.body.error.fields;
    assert.deepEqual([first.field, first.code], [field, code], body);
    assert.doesNotMatch(res.text, /0912345678/);
  }
  const plain = await money(owner, findings.first, '{"verified_vnd":1}', 'text/plain');
  denied(plain, 400, 'VALIDATION_ERROR');
  const big = `{"verified_vnd":1${' '.repeat(2000)}}`;
  denied(await money(owner, findings.first, big), 413, 'PAYLOAD_TOO_LARGE');
  assert.deepEqual(await levels('first'), [0n, 100000n, null]);
});

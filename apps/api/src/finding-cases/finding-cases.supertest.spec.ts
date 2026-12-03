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
let wildcard: string;
let warehouseRole: string;
let otherOwner: string;
const findings: Record<string, string> = {};

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Finding case fixture',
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
  const row = await db.warehouse.create({
    data: {
      merchant_id: merchant,
      code,
      name: code,
      contact_name: 'Fixture',
      contact_phone: '0',
      address_line: 'Fixture',
      district: 'Fixture',
      city: 'Fixture',
      address_json: {},
    },
  });
  return row.id;
}

/** A shipment and one D1 finding on it, stored at warehouse `ref`. */
async function finding(merchant: string, key: string, ref: string | null, amount = 125000n) {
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
      amount,
    },
  });
  findings[key] = row.id;
}

const call = (method: 'get' | 'post', token: string | null, id: string) => {
  const req = request(app.getHttpServer())
    [method](`/api/v1/findings/${id}/case`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const open = (token: string | null, id: string) => call('post', token, id);
const read = (token: string | null, id: string) => call('get', token, id);

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

const cases = (key: string) =>
  db.findingCase.count({ where: { merchant_id: shop, discrepancy_id: findings[key] } });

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
    throw new Error('[FAIL_CLOSED] Finding case Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Finding case shop' })),
  });
  const grantedCode = `WH-A-${shop.slice(0, 8)}`;
  const granted = await warehouse(shop, grantedCode);
  const hidden = await warehouse(shop, `WH-B-${shop.slice(0, 8)}`);
  owner = (await session(shop, 'OWNER')).token;
  // ACCOUNTANT holds reconciliation:run_review_audit; this one is granted the first warehouse only.
  scoped = (await session(shop, 'ACCOUNTANT', [granted])).token;
  // Every branch and warehouse granted, but no search:tenant_wide.
  wildcard = (await session(shop, 'ACCOUNTANT', ['*'])).token;
  // WAREHOUSE does not hold reconciliation:run_review_audit.
  warehouseRole = (await session(shop, 'WAREHOUSE')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  await finding(shop, 'first', grantedCode);
  await finding(shop, 'raced', granted);
  await finding(shop, 'unopened', granted);
  await finding(shop, 'elsewhere', hidden);
  await finding(shop, 'unassigned', null);
  await finding(shop, 'huge', granted, BigInt(Number.MAX_SAFE_INTEGER) + 1n);
  await finding(other, 'foreign', null);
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

test('AC-CAS-01-01 opening a finding creates its SUSPECTED case with an ids-only audit row', async () => {
  const res = await open(scoped, findings.first);
  assert.equal(res.status, 201);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const body = res.body as FindingCaseResponse;
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(body.data.finding_id, findings.first);
  assert.equal(body.data.status, 'SUSPECTED');
  assert.equal(body.data.suspected_vnd, 125000);
  assert.equal(body.data.finding.type, 'D1_WEIGHT');
  assert.ok(Date.parse(body.data.opened_at) > 0);
  const audits = await db.auditLog.findMany({
    where: { merchant_id: shop, action: 'finding_case.opened', entity_id: body.data.id },
  });
  assert.equal(audits.length, 1);
  assert.deepEqual(audits[0].new_value, { finding_id: findings.first, status: 'SUSPECTED' });
  assert.equal(audits[0].reason, null);
});

test('AC-CAS-01-02 opening again returns the same case; concurrent opens make one case', async () => {
  const first = (await open(owner, findings.first)).body as FindingCaseResponse;
  const again = await open(owner, findings.first);
  assert.equal(again.status, 200);
  assert.equal((again.body as FindingCaseResponse).data.id, first.data.id);
  assert.equal(await cases('first'), 1);
  // Two opens of a fresh finding: only one insert can lose, and its retry must see the winner.
  const raced = await Promise.all([open(owner, findings.raced), open(scoped, findings.raced)]);
  assert.deepEqual(raced.map((r) => r.status).sort(), [200, 201]);
  const [a, b] = raced.map((r) => (r.body as FindingCaseResponse).data.id);
  assert.equal(a, b);
  assert.equal(await cases('raced'), 1);
});

test('AC-CAS-01-03 the case is read back; a finding without a case is CASE_NOT_OPENED', async () => {
  const opened = (await open(owner, findings.first)).body as FindingCaseResponse;
  const res = await read(scoped, findings.first);
  assert.equal(res.status, 200);
  assert.equal(res.headers.etag, undefined);
  assert.deepEqual((res.body as FindingCaseResponse).data, opened.data);
  denied(await read(owner, findings.unopened), 404, 'CASE_NOT_OPENED');
});

test('AC-CAS-01-04 scope and tenant: out-of-scope, foreign and unknown ids are the same 404', async () => {
  await open(owner, findings.elsewhere);
  for (const call of [open, read]) {
    denied(await call(scoped, findings.elsewhere), 404, 'RESOURCE_NOT_FOUND');
    denied(await call(otherOwner, findings.first), 404, 'RESOURCE_NOT_FOUND');
    denied(await call(owner, findings.foreign), 404, 'RESOURCE_NOT_FOUND');
    denied(await call(owner, randomUUID()), 404, 'RESOURCE_NOT_FOUND');
    denied(await call(owner, 'not-a-uuid'), 404, 'RESOURCE_NOT_FOUND');
    const malformed = await call(owner, '%FF');
    denied(malformed, 404, 'RESOURCE_NOT_FOUND');
    assert.doesNotMatch(malformed.text, /%FF|\\xff/i);
    denied(await call(null, '%FF'), 401, 'UNAUTHENTICATED');
  }
  assert.equal((await read(owner, findings.elsewhere)).status, 200);
  // A finding naming neither origin: a reader without search:tenant_wide cannot see its case,
  // even when granted every warehouse, so repeating the open must not return it either.
  assert.equal((await open(owner, findings.unassigned)).status, 201);
  for (const call of [open, read])
    denied(await call(wildcard, findings.unassigned), 404, 'RESOURCE_NOT_FOUND');
  assert.equal(await cases('unassigned'), 1);
  assert.equal(
    await db.findingCase.count({ where: { merchant_id: other, discrepancy_id: findings.first } }),
    0
  );
  assert.equal((await open(otherOwner, findings.foreign)).status, 201);
});

test('AC-CAS-01-05 no session, no permission, a body or a revoked session are refused', async () => {
  for (const call of [open, read]) {
    denied(await call(null, findings.first), 401, 'UNAUTHENTICATED');
    denied(await call(warehouseRole, findings.first), 403, 'FORBIDDEN');
    const withBody = await call(owner, findings.first)
      .set('Content-Type', 'application/json')
      .send('{"x":');
    denied(withBody, 400, 'VALIDATION_ERROR');
    assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
  }
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  for (const call of [open, read]) {
    const res = await call(ended.token, findings.first);
    denied(res, 401, 'SESSION_INVALID');
    assert.equal(res.body.error.next_action, 'LOGIN');
  }
});

test('AC-CAS-01-06 an amount beyond the safe integer range fails closed with no case', async () => {
  const res = await open(owner, findings.huge);
  denied(res, 500, 'INTERNAL_ERROR');
  assert.equal(res.body.error.retryable, false);
  assert.equal(await cases('huge'), 0);
});

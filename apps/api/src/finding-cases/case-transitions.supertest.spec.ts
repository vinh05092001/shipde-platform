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
      full_name: 'Finding case transition fixture',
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
  const tracking_code = `CAT${randomUUID().replaceAll('-', '').toUpperCase()}`;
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

/** Each request is built only when awaited. */
const move = (token: string | null, id: string, body: unknown, type = 'application/json') => {
  const req = request(app.getHttpServer())
    .post(`/api/v1/findings/${id}/case/transitions`)
    .set('x-correlation-id', randomUUID())
    .set('Content-Type', type);
  if (token !== null) req.set('Authorization', `Bearer ${token}`);
  return req.send(typeof body === 'string' ? body : JSON.stringify(body));
};
const openCase = (key: string) =>
  request(app.getHttpServer())
    .post(`/api/v1/findings/${findings[key]}/case`)
    .set('Authorization', `Bearer ${owner}`);
/** Fixture shortcut: put the opened case of `key` straight into `status`. */
const setState = (key: string, status: string) =>
  db.findingCase.updateMany({
    where: { merchant_id: shop, discrepancy_id: findings[key] },
    data: { status },
  });
const stateOf = async (key: string) =>
  (await db.findingCase.findFirst({ where: { merchant_id: shop, discrepancy_id: findings[key] } }))
    ?.status;
const audits = (key: string) =>
  db.auditLog.findMany({
    where: {
      merchant_id: shop,
      action: 'finding_case.transitioned',
      new_value: { path: ['finding_id'], equals: findings[key] },
    },
  });

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(res.headers['cache-control'], 'private, no-store');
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
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (
    !url ||
    !parsed ||
    !/^postgres(?:ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Case transition Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Case transition shop' })),
  });
  const granted = await warehouse(shop, `WH-A-${shop.slice(0, 8)}`);
  const hidden = await warehouse(shop, `WH-B-${shop.slice(0, 8)}`);
  owner = (await session(shop, 'OWNER')).token;
  // ACCOUNTANT holds run_review_audit and claim:verify_submit; granted the first warehouse only.
  scoped = (await session(shop, 'ACCOUNTANT', [granted])).token;
  // WAREHOUSE holds neither permission.
  warehouseRole = (await session(shop, 'WAREHOUSE')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  for (const key of ['walk', 'stale', 'raced', 'repeat', 'checks', 'unopened'])
    await finding(shop, key, granted);
  await finding(shop, 'elsewhere', hidden);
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

test('AC-CAS-03-01 a case reaches a carrier outcome, supplements and becomes accepted unpaid', async () => {
  assert.equal((await openCase('walk')).status, 201);
  const steps = [
    ['SUSPECTED', 'INTERNALLY_VERIFIED'],
    ['INTERNALLY_VERIFIED', 'READY_TO_SUBMIT'],
    ['READY_TO_SUBMIT', 'SUBMITTED'],
    ['SUBMITTED', 'CARRIER_ACCEPTED_PARTIAL'],
    ['CARRIER_ACCEPTED_PARTIAL', 'SUPPLEMENTING'],
    ['SUPPLEMENTING', 'SUBMITTED'],
    ['SUBMITTED', 'CARRIER_ACCEPTED_FULL'],
    ['CARRIER_ACCEPTED_FULL', 'ACCEPTED_UNPAID'],
  ];
  for (const [from, to] of steps) {
    const res = await move(scoped, findings.walk, { from, to });
    assert.equal(res.status, 200, `${from} -> ${to}`);
    assert.equal(res.headers.etag, undefined);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    const body = res.body as FindingCaseResponse;
    assert.equal(body.data.status, to);
    assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  }
  assert.equal(await stateOf('walk'), 'ACCEPTED_UNPAID');
  const rows = await audits('walk');
  assert.equal(rows.length, steps.length);
  for (const row of rows) {
    assert.deepEqual(Object.keys(row.new_value as object).sort(), ['finding_id', 'status']);
    assert.equal(row.reason, null);
  }
});

test('AC-CAS-03-03 stale, illegal and concurrent decisions: one applies, the rest are 409', async () => {
  await openCase('stale');
  await setState('stale', 'CARRIER_REJECTED');
  const full = { from: 'SUBMITTED', to: 'CARRIER_ACCEPTED_FULL' };
  denied(await move(owner, findings.stale, full), 409, 'CASE_STATE_CHANGED');
  const illegal = { from: 'CARRIER_REJECTED', to: 'CARRIER_ACCEPTED_FULL' };
  denied(await move(owner, findings.stale, illegal), 409, 'TRANSITION_NOT_ALLOWED');
  assert.equal(await stateOf('stale'), 'CARRIER_REJECTED');
  const close = { from: 'CARRIER_REJECTED', to: 'CLOSED_UNRECOVERED' };
  assert.equal((await move(owner, findings.stale, close)).status, 200);
  await openCase('raced');
  await setState('raced', 'SUBMITTED');
  const raced = await Promise.all([
    move(owner, findings.raced, full),
    move(scoped, findings.raced, { from: 'SUBMITTED', to: 'CARRIER_REJECTED' }),
  ]);
  assert.deepEqual(raced.map((r) => r.status).sort(), [200, 409]);
  const winner = raced.find((r) => r.status === 200)?.body as FindingCaseResponse;
  assert.equal(await stateOf('raced'), winner.data.status);
  assert.equal((await audits('raced')).length, 1);
});

test('AC-CAS-03-04 repeating a decision returns the case and writes nothing more', async () => {
  await openCase('repeat');
  await setState('repeat', 'SUBMITTED');
  const decision = { from: 'SUBMITTED', to: 'CARRIER_REJECTED' };
  assert.equal((await move(owner, findings.repeat, decision)).status, 200);
  const again = await move(scoped, findings.repeat, decision);
  assert.equal(again.status, 200);
  assert.equal((again.body as FindingCaseResponse).data.status, 'CARRIER_REJECTED');
  assert.equal((await audits('repeat')).length, 1);
});

test('AC-CAS-03-05 session, permission, scope and tenant are checked before any write', async () => {
  await openCase('checks');
  await openCase('elsewhere');
  const decision = { from: 'SUSPECTED', to: 'DISMISSED' };
  denied(await move(null, findings.checks, decision), 401, 'UNAUTHENTICATED');
  denied(await move(warehouseRole, findings.checks, decision), 403, 'FORBIDDEN');
  denied(await move(scoped, findings.elsewhere, decision), 404, 'RESOURCE_NOT_FOUND');
  denied(await move(otherOwner, findings.checks, decision), 404, 'RESOURCE_NOT_FOUND');
  denied(await move(owner, findings.foreign, decision), 404, 'RESOURCE_NOT_FOUND');
  denied(await move(owner, randomUUID(), decision), 404, 'RESOURCE_NOT_FOUND');
  const malformed = await move(owner, '%FF', decision);
  denied(malformed, 404, 'RESOURCE_NOT_FOUND');
  assert.doesNotMatch(malformed.text, /%FF|\\xff/i);
  denied(await move(owner, findings.unopened, decision), 404, 'CASE_NOT_OPENED');
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await move(ended.token, findings.checks, decision);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
  assert.equal(await stateOf('checks'), 'SUSPECTED');
  assert.equal((await audits('checks')).length + (await audits('elsewhere')).length, 0);
});

test('AC-CAS-03-06 bad bodies are canonical 400, 413 and 415 and never echoed', async () => {
  const bad: Array<[unknown, string, number]> = [
    [{ from: 'SUSPECTED' }, 'application/json', 400],
    [{ from: 'SUSPECTED', to: 'DISMISSED', note: '0912345678' }, 'application/json', 400],
    [{ from: 'SUSPECTED', to: 'dismissed' }, 'application/json', 400],
    ['{"from":"SUSPECTED","to":"X","to":"DISMISSED"}', 'application/json', 400],
    ['{"from":', 'application/json', 400],
    [{ from: 'SUSPECTED', to: 'DISMISSED' }, 'text/plain', 415],
    [{ from: 'A'.repeat(2048), to: 'DISMISSED' }, 'application/json', 413],
  ];
  for (const [body, type, status] of bad) {
    const res = await move(owner, findings.checks, body, type);
    assert.equal(res.status, status);
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    assert.doesNotMatch(res.text, /0912345678|"dismissed"/);
  }
  assert.equal(await stateOf('checks'), 'SUSPECTED');
});

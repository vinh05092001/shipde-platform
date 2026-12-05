import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { CarrierVault } from './carrier-vault';

// FEAT-CAR-02 Slice A2a: authorization table, provider variants and partner carriers (AC-06–08).
const route = '/api/v1/carrier-accounts';
const tenants: string[] = [];
const inherited = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;

before(async () => {
  // CI copies .env.example without exporting DATABASE_URL; that database is the runner's own.
  const ci =
    process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined;
  const url = process.env.DATABASE_URL?.trim() || ci;
  if (!url) throw new Error('[FAIL_CLOSED] DATABASE_URL must be injected for carrier Supertests.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { CAN_SERVICE_TEST } = await import('./verification-queue.js');
  const { applyBodyParsers } = await import('../body-parsers.js');
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CarrierVault)
    .useValue(new CarrierVault(randomBytes(32)))
    .overrideProvider(CAN_SERVICE_TEST)
    .useValue((_carrier: string, env: string) => env === 'sandbox')
    .compile();
  app = module.createNestApplication<NestExpressApplication>();
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  await app.get(RbacService).ensurePlatformSeed();
  db = app.get(PrismaService);
});

after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: tenants } } });
  } finally {
    await app?.close();
    if (inherited === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = inherited;
  }
});

type Member = {
  role?: RoleEnum;
  custom_role_id?: string;
  warehouse_scopes?: string[];
  freshMfa?: boolean;
};
async function login(merchant_id: string, m: Member = {}) {
  const role = m.role ?? 'OWNER';
  const user = await db.user.create({
    data: {
      merchant_id,
      role,
      custom_role_id: m.custom_role_id,
      status: 'active',
      full_name: 'Carrier contract test',
      email: randomUUID() + '@example.invalid',
      password_hash: 'unused',
      store_scopes: ['*'],
      warehouse_scopes: m.warehouse_scopes ?? ['*'],
      carrier_account_scopes: ['*'],
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: merchant_id, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      id: sid,
      merchant_id,
      user_id: user.id,
      device_id: sid,
      status: 'ACTIVE',
      auth_assurance: m.freshMfa ? 'MFA' : 'PASSWORD',
      mfa_verified_at: m.freshMfa ? new Date() : null,
      expires_at: new Date(Date.now() + 3600000),
      session_token_hash: createHash('sha256').update(token).digest('hex'),
    },
  });
  return token;
}
async function shop() {
  const id = randomUUID();
  tenants.push(id);
  await db.merchant.create({ data: { id, name: 'Carrier contract', code: id } });
  return { id, owner: await login(id) };
}
async function warehouse(merchant_id: string) {
  const code = 'WH-' + randomUUID().slice(0, 8);
  const address = { district: 'Test', city: 'Test', address_json: {}, address_line: 'Test' };
  const data = { merchant_id, code, name: code, contact_name: 'Test', contact_phone: '0' };
  return (await db.warehouse.create({ data: { ...data, ...address } })).id;
}
async function customRole(merchant_id: string, codes: string[]) {
  const role = await db.role.create({ data: { merchant_id, name: 'Carrier ' + randomUUID() } });
  for (const code of codes) await grant(role.id, code);
  return role.id;
}
async function grant(role_id: string, code: string) {
  const permission = await db.permission.findUniqueOrThrow({ where: { code } });
  await db.rolePermission.create({ data: { role_id, permission_id: permission.id } });
}
function input(shop_id: string, extra: Record<string, unknown> = {}) {
  return {
    carrier_code: 'GHN',
    alias: randomUUID(),
    permission_profile: 'OBSERVE',
    environment: 'sandbox',
    scope: { shop_id, warehouse_id: null as string | null },
    external_account_ref: '12345',
    credential: { token: randomBytes(32).toString('hex') },
    ...extra,
  };
}
// Built only when awaited; a string is sent as the raw body so the route reader sees it as is.
function post(token: string, body: unknown) {
  return request(app.getHttpServer())
    .post(route)
    .set('Authorization', 'Bearer ' + token)
    .set('Idempotency-Key', randomUUID())
    .set('Content-Type', 'application/json')
    .send(typeof body === 'string' ? body : JSON.stringify(body));
}
function list(token: string) {
  return request(app.getHttpServer())
    .get(route)
    .set('Authorization', 'Bearer ' + token);
}
const count = (merchant_id: string) => db.carrierAccount.count({ where: { merchant_id } });
function envelope(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

test('AC-CAR-02-06 role table, delegated scopes, revoked grants and ACTION requests', async () => {
  const s = await shop();
  const [w1, w2] = [await warehouse(s.id), await warehouse(s.id)];
  const ids: Record<string, string> = {};
  for (const [name, warehouse_id] of [
    ['shop', null],
    ['w1', w1],
    ['w2', w2],
  ] as const) {
    const scope = { shop_id: s.id, warehouse_id };
    ids[name] = (await post(s.owner, input(s.id, { scope })).expect(202)).body.data.resource_id;
  }
  const roleId = await customRole(s.id, ['iam:connect_observe_token']);
  const manager = await login(s.id, {
    role: 'OPS_CSKH',
    custom_role_id: roleId,
    warehouse_scopes: [w1],
    freshMfa: false,
  });
  const seen = (await list(manager).expect(200)).body.data.map((r: { id: string }) => r.id);
  assert.deepEqual(seen, [ids.w1]);
  const action = (warehouse_id: string | null) =>
    input(s.id, { permission_profile: 'ACTION', scope: { shop_id: s.id, warehouse_id } });
  // Operator decision 2026-12-05 (D23): ACTION needs CAR-03 authority + fresh MFA.
  envelope(await post(s.owner, action(null)), 403, 'MFA_FRESH_AUTH_REQUIRED');
  const freshOwner = await login(s.id, { role: 'OWNER', freshMfa: true });
  const ownerAction = (await post(freshOwner, action(null)).expect(202)).body.data;
  const ownerRow = await db.carrierAccount.findFirstOrThrow({
    where: { merchant_id: s.id, id: ownerAction.resource_id },
  });
  assert.deepEqual(
    [ownerRow.permission_profile, ownerRow.tier, ownerRow.status],
    ['ACTION', 'L0_OBSERVE', 'TESTING']
  );
  envelope(await post(manager, action(w1)), 403, 'FORBIDDEN');
  await grant(roleId, 'iam:grant_action_permission');
  // Delegated manager without fresh MFA is denied before any write.
  envelope(await post(manager, action(w1)), 403, 'MFA_FRESH_AUTH_REQUIRED');
  const freshManager = await login(s.id, {
    role: 'OPS_CSKH',
    custom_role_id: roleId,
    warehouse_scopes: [w1],
    freshMfa: true,
  });
  const accepted = (await post(freshManager, action(w1)).expect(202)).body.data;
  const row = await db.carrierAccount.findFirstOrThrow({
    where: { merchant_id: s.id, id: accepted.resource_id },
  });
  // Requested profile only: no capability tier and no verified state.
  assert.deepEqual(
    [row.permission_profile, row.tier, row.status],
    ['ACTION', 'L0_OBSERVE', 'TESTING']
  );
  envelope(await post(freshManager, action(w2)), 403, 'FORBIDDEN');
  // Non-CAR-03 role (WAREHOUSE) cannot create ACTION even with the custom role and fresh MFA.
  const warehouseDelegate = await login(s.id, {
    role: 'WAREHOUSE',
    custom_role_id: roleId,
    warehouse_scopes: [w1],
    freshMfa: true,
  });
  envelope(await post(warehouseDelegate, action(w1)), 403, 'FORBIDDEN');
  await db.rolePermission.deleteMany({ where: { role_id: roleId } });
  envelope(await list(freshManager), 403, 'FORBIDDEN');
  const observe = input(s.id, { scope: { shop_id: s.id, warehouse_id: w1 } });
  envelope(await post(freshManager, observe), 403, 'FORBIDDEN');
  // All six denials above are audited without the submitted body.
  const denied = { merchant_id: s.id, action: 'carrier.connect.denied' };
  assert.equal(await db.auditLog.count({ where: denied }), 6);
  for (const role of ['OPS_CSKH', 'ACCOUNTANT', 'WAREHOUSE', 'PLATFORM_ADMIN'] as const) {
    const token = await login(s.id, { role, freshMfa: true });
    envelope(await list(token), 403, 'FORBIDDEN');
    envelope(await post(token, action(w1)), 403, 'FORBIDDEN');
  }
  assert.equal(await count(s.id), 5);
});

test('AC-CAR-02-07 GHN and GHTK forms, field errors, foreign warehouse and body envelope', async () => {
  const a = await shop(),
    b = await shop();
  const ghtk = input(a.id, { carrier_code: 'GHTK', external_account_ref: null });
  const { data } = (await post(a.owner, ghtk).expect(202)).body;
  const row = await db.carrierAccount.findFirstOrThrow({
    where: { merchant_id: a.id, id: data.resource_id },
  });
  assert.deepEqual(
    [row.carrier_code, row.external_account_ref, row.environment],
    ['GHTK', null, 'sandbox']
  );
  const noEnvironment: Record<string, unknown> = input(a.id);
  delete noEnvironment.environment;
  const cases: Array<[Record<string, unknown>, string, string]> = [
    [noEnvironment, 'environment', 'REQUIRED'],
    [input(a.id, { carrier_code: 'GHTK' }), 'external_account_ref', 'INVALID_VALUE'],
    [input(a.id, { external_account_ref: null }), 'external_account_ref', 'INVALID_VALUE'],
    [input(a.id, { environment: 'staging' }), 'environment', 'INVALID_VALUE'],
    [input(a.id, { tier: 'L2_EXECUTE' }), 'body', 'INVALID_VALUE'],
  ];
  for (const [body, field, code] of cases) {
    const res = await post(a.owner, body);
    envelope(res, 400, 'VALIDATION_ERROR');
    assert.deepEqual(res.body.error.fields, [{ field, code, message: 'Kiểm tra trường này' }]);
    const { token } = body.credential as { token: string };
    assert.ok(!JSON.stringify(res.body).includes(token));
  }
  const foreign = await warehouse(b.id);
  const scope = { shop_id: a.id, warehouse_id: foreign };
  envelope(await post(a.owner, input(a.id, { scope })), 403, 'FORBIDDEN');
  envelope(await post(a.owner, '{"carrier_code":'), 400, 'VALIDATION_ERROR');
  envelope(
    await post(a.owner, JSON.stringify(input(a.id, { pad: 'x'.repeat(17000) }))),
    413,
    'PAYLOAD_TOO_LARGE'
  );
  const listed = await list(a.owner).expect(200);
  assert.equal(listed.headers['cache-control'], 'private, no-store');
  assert.equal(listed.headers.etag, undefined);
  assert.deepEqual([await count(a.id), await count(b.id)], [1, 0]);
});

test('AC-CAR-02-08 canonical codes, legacy aliases, unknown codes and partner carriers', async () => {
  const s = await shop();
  for (const carrier_code of ['VIETTEL_POST', 'VTP', 'JT', 'JT_EXPRESS']) {
    const body = input(s.id, { carrier_code });
    const res = await post(s.owner, body);
    envelope(res, 409, 'PARTNER_CONFIRMATION_REQUIRED');
    assert.ok(res.body.error.next_action);
    assert.ok(!JSON.stringify(res.body).includes(body.credential.token));
  }
  for (const carrier_code of ['vtp', 'NINJAVAN', 'constructor']) {
    const res = await post(s.owner, input(s.id, { carrier_code }));
    envelope(res, 400, 'VALIDATION_ERROR');
    assert.equal(res.body.error.fields[0].field, 'carrier_code');
  }
  assert.equal(await count(s.id), 0);
  assert.equal(await db.carrierTestRequest.count({ where: { merchant_id: s.id } }), 0);
  const ghn = (await post(s.owner, input(s.id)).expect(202)).body.data;
  const rows = (await list(s.owner).expect(200)).body.data;
  assert.deepEqual(
    rows.map((r: { id: string; carrier_code: string }) => [r.id, r.carrier_code]),
    [[ghn.resource_id, 'GHN']]
  );
});

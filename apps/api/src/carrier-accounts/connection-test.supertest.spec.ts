import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { CarrierVault } from './carrier-vault';
import type { CarrierProbe, ProbeInput, ProbeOutcome } from './carrier-probe';

const tenants: string[] = [];
const captured: unknown[][] = [];
const vault = new CarrierVault(randomBytes(32));
const route = '/api/v1/carrier-accounts';
// Scripted stub: no network. Each call records the decrypted input and answers the next outcome.
const calls: ProbeInput[] = [];
let next: ProbeOutcome = { kind: 'AUTHENTICATED', shops: ['12345'] };
const probe: CarrierProbe = {
  canProbe: (env) => env === 'sandbox',
  probe: async (input) => (calls.push(input), next),
};
let app: INestApplication;
let db: PrismaService;

before(async () => {
  const ciDatabaseUrl =
    process.env.CI === 'true' || process.env.CI === '1'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined;
  const url =
    process.env.DATABASE_URL?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() || ciDatabaseUrl;
  if (!url)
    throw new Error(
      '[FAIL_CLOSED] DATABASE_URL must be explicitly injected for carrier Supertests.'
    );
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { CAN_SERVICE_TEST } = await import('./verification-queue.js');
  const { CARRIER_PROBE } = await import('./carrier-probe.js');
  const { ConnectQueueConsumer } = await import('./connect-consumer.js');
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CarrierVault)
    .useValue(vault)
    .overrideProvider(CAN_SERVICE_TEST)
    .useValue((_carrier: string, env: string) => env === 'sandbox')
    .overrideProvider(CARRIER_PROBE)
    .useValue(probe)
    // A1 tests drive TESTING accounts by hand; the A2 queue consumer must not settle them.
    .overrideProvider(ConnectQueueConsumer)
    .useValue({})
    .compile();
  app = module.createNestApplication();
  const capture = (...args: unknown[]) => {
    captured.push(args);
  };
  app.useLogger({ log: capture, error: capture, warn: capture, debug: capture, verbose: capture });
  await app.init();
  await app.get(RbacService).ensurePlatformSeed();
  db = app.get(PrismaService);
});
after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: tenants } } });
  } finally {
    await app?.close();
  }
});

async function login(merchant_id: string, role: RoleEnum = 'OWNER') {
  const user = await db.user.create({
    data: {
      merchant_id,
      role,
      status: 'active',
      full_name: 'Carrier test',
      email: randomUUID() + '@example.invalid',
      password_hash: 'unused',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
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
      expires_at: new Date(Date.now() + 3600000),
      session_token_hash: createHash('sha256').update(token).digest('hex'),
    },
  });
  return token;
}
async function shop() {
  const id = randomUUID();
  tenants.push(id);
  await db.merchant.create({ data: { id, name: 'Carrier test', code: id } });
  return { id, owner: await login(id) };
}
/** Connects a sandbox GHN account through the real CAR-02 route; returns its ID and token. */
async function connect(owner: string, shop_id: string) {
  const token = randomBytes(32).toString('hex');
  const res = await request(app.getHttpServer())
    .post(route)
    .set('Authorization', 'Bearer ' + owner)
    .set('Idempotency-Key', randomUUID())
    .send({
      carrier_code: 'GHN',
      alias: randomUUID(),
      permission_profile: 'OBSERVE',
      environment: 'sandbox',
      scope: { shop_id, warehouse_id: null },
      external_account_ref: '12345',
      credential: { token },
    })
    .expect(202);
  return { id: res.body.data.resource_id as string, token };
}
function testAccount(owner: string | null, id: string, key: string | null = randomUUID()) {
  const req = request(app.getHttpServer()).post(`${route}/${id}/test`);
  if (owner) req.set('Authorization', 'Bearer ' + owner);
  if (key) req.set('Idempotency-Key', key);
  return req;
}
const status = (merchant_id: string, id: string) =>
  db.carrierAccount.findFirstOrThrow({ where: { merchant_id, id }, select: { status: true } });
const tests = (merchant_id: string) =>
  db.carrierTestRequest.count({ where: { merchant_id, operation: 'TEST' } });

test('AC-CAR-04-01 owner test authenticates, records grants, activates and replays', async () => {
  const s = await shop();
  const account = await connect(s.owner, s.id);
  next = { kind: 'AUTHENTICATED', shops: ['999', '12345'] };
  const before = calls.length;
  const key = randomUUID();
  const res = await testAccount(s.owner, account.id, key).expect(202);
  assert.deepEqual(calls.slice(before), [
    { carrierCode: 'GHN', environment: 'sandbox', token: account.token, shopId: '12345' },
  ]);
  const { data } = res.body;
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(data.status, 'SUCCEEDED');
  assert.equal(data.resource_id, account.id);
  assert.equal(data.result.account_status, 'ACTIVE');
  assert.deepEqual(data.result.capabilities, ['AUTHENTICATE', 'SHOP_ACCESS']);
  assert.equal(data.result.error_code, null);
  assert.ok(Number.isInteger(data.result.latency_ms) && Date.parse(data.result.checked_at));
  const row = await db.carrierTestRequest.findFirstOrThrow({
    where: { merchant_id: s.id, id: data.command_id },
  });
  assert.equal(row.status, 'SUCCEEDED');
  assert.equal(row.checked_at?.toISOString(), data.result.checked_at);
  const listed = await request(app.getHttpServer())
    .get(route)
    .set('Authorization', 'Bearer ' + s.owner)
    .expect(200);
  assert.equal(listed.body.data[0].status, 'ACTIVE');
  // Same key: the recorded result, no second provider call and no second request row.
  const replay = await testAccount(s.owner, account.id, key).expect(202);
  assert.deepEqual(replay.body.data, data);
  assert.equal(calls.length, before + 1);
  assert.equal(await tests(s.id), 1);
});

test('AC-CAR-04-02 rejected or unreachable shop invalidates; transient failures keep TESTING', async () => {
  const s = await shop();
  const cases: [ProbeOutcome, string, string][] = [
    [{ kind: 'REJECTED' }, 'CARRIER_AUTH_REQUIRED', 'INVALID'],
    [{ kind: 'AUTHENTICATED', shops: ['999'] }, 'CARRIER_SHOP_NOT_GRANTED', 'INVALID'],
    [{ kind: 'TIMEOUT' }, 'CARRIER_TIMEOUT', 'TESTING'],
    [{ kind: 'RATE_LIMITED' }, 'CARRIER_RATE_LIMITED', 'TESTING'],
  ];
  for (const [outcome, error_code, account_status] of cases) {
    const account = await connect(s.owner, s.id);
    next = outcome;
    const { data } = (await testAccount(s.owner, account.id).expect(202)).body;
    assert.equal(data.status, 'FAILED');
    assert.equal(data.result.error_code, error_code);
    assert.equal(data.result.account_status, account_status);
    assert.deepEqual(await status(s.id, account.id), { status: account_status });
    if (account_status === 'INVALID') {
      // INVALID needs new credentials (CAR-05); a new test is refused without a provider call.
      const before = calls.length;
      const res = await testAccount(s.owner, account.id).expect(409);
      assert.equal(res.body.error.code, 'CARRIER_ACCOUNT_STATE_CONFLICT');
      assert.equal(calls.length, before);
    }
  }
});

test('AC-CAR-04-03 foreign, unauthenticated and unpermitted callers learn nothing', async () => {
  const a = await shop(),
    b = await shop();
  const account = await connect(a.owner, a.id);
  const before = calls.length;
  const foreign = await testAccount(b.owner, account.id).expect(404);
  const missing = await testAccount(b.owner, randomUUID()).expect(404);
  assert.deepEqual(foreign.body.error, missing.body.error);
  await testAccount(null, account.id).expect(401);
  await testAccount(await login(a.id, 'OPS_CSKH'), account.id).expect(403);
  await testAccount(await login(a.id, 'PLATFORM_ADMIN'), account.id).expect(403);
  assert.equal(calls.length, before);
  assert.equal(await tests(a.id), 0);
  assert.deepEqual(await status(a.id, account.id), { status: 'TESTING' });
  const denied = await db.auditLog.findMany({
    where: { merchant_id: b.id, action: 'carrier.test.denied' },
  });
  assert.equal(denied.length, 2);
  assert.ok(!JSON.stringify(denied).includes(account.id));
});

test('AC-CAR-04-04 the credential never reaches responses, rows, audit or logs', async () => {
  const s = await shop();
  const account = await connect(s.owner, s.id);
  const start = captured.length;
  next = { kind: 'REJECTED' };
  const res = await testAccount(s.owner, account.id).expect(202);
  const where = { merchant_id: s.id };
  const audit = await db.auditLog.findMany({
    where: { ...where, action: 'carrier.test.completed' },
  });
  assert.equal(audit.length, 1);
  assert.deepEqual(
    Object.keys(audit[0].new_value as object).sort(),
    [
      'account_status',
      'capabilities',
      'command_id',
      'correlation_id',
      'error_code',
      'latency_ms',
      'status',
    ].sort()
  );
  const rows = await db.carrierTestRequest.findMany({ where });
  const version = await db.carrierCredentialVersion.findFirstOrThrow({ where });
  const sinks = JSON.stringify([res.body, audit, rows, captured.slice(start)]);
  assert.ok(!sinks.includes(account.token.slice(-12)));
  assert.ok(!JSON.stringify(res.body).includes(version.id));
});

test('AC-CAR-04-05 cooldown, key reuse, bad input and unconfigured environment', async () => {
  const s = await shop();
  const first = await connect(s.owner, s.id);
  const second = await connect(s.owner, s.id);
  next = { kind: 'TIMEOUT' };
  const key = randomUUID();
  await testAccount(s.owner, first.id, key).expect(202);
  const limited = await testAccount(s.owner, first.id).expect(429);
  assert.equal(limited.body.error.code, 'CARRIER_TEST_RATE_LIMITED');
  assert.ok(Number(limited.headers['retry-after']) > 0);
  const reused = await testAccount(s.owner, second.id, key).expect(409);
  assert.equal(reused.body.error.code, 'IDEMPOTENCY_CONFLICT');
  const bad = await testAccount(s.owner, 'not-a-uuid', null).expect(400);
  assert.deepEqual(
    bad.body.error.fields.map((f: { field: string }) => f.field),
    ['id', 'Idempotency-Key']
  );
  // An environment without a configured endpoint fails closed and writes nothing.
  await db.carrierAccount.update({ where: { id: second.id }, data: { environment: 'production' } });
  const closed = await testAccount(s.owner, second.id).expect(503);
  assert.equal(closed.body.error.code, 'CARRIER_VERIFICATION_UNAVAILABLE');
  assert.equal(await tests(s.id), 1);
});

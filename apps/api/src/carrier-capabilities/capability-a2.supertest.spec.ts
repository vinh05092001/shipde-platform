import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import type { CarrierProbe, ProbeOutcome } from '../carrier-accounts/carrier-probe';
import type { CapabilityRegistry } from './capability-registry';

const tenants: string[] = [];
const vault = new CarrierVault(randomBytes(32));
const previousUrl = process.env.DATABASE_URL;
// Scripted stub: no network; the next test answers `next`, and `calls` counts provider calls.
let next: ProbeOutcome = { kind: 'AUTHENTICATED', shops: ['12345'] };
let calls = 0;
const probe: CarrierProbe = {
  canProbe: (env) => env === 'sandbox',
  probe: async () => (calls++, next),
};
let app: INestApplication;
let db: PrismaService;
let registry: CapabilityRegistry;

before(async () => {
  // CI copies .env.example without exporting DATABASE_URL; anywhere else the URL must be injected.
  const ciUrl =
    process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined;
  const url = process.env.DATABASE_URL?.trim() || ciUrl;
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  assert.ok(
    parsed &&
      /^postgres(ql)?:$/.test(parsed.protocol) &&
      parsed.hostname &&
      parsed.pathname.length > 1,
    '[FAIL_CLOSED] Inject DATABASE_URL for a dedicated PostgreSQL test database'
  );
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { CARRIER_PROBE } = await import('../carrier-accounts/carrier-probe.js');
  const { CAN_SERVICE_TEST } = await import('../carrier-accounts/verification-queue.js');
  const { ConnectQueueConsumer } = await import('../carrier-accounts/connect-consumer.js');
  const { CapabilityRegistry } = await import('./capability-registry.js');
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CarrierVault)
    .useValue(vault)
    .overrideProvider(CAN_SERVICE_TEST)
    .useValue((_carrier: string, env: string) => env === 'sandbox')
    .overrideProvider(CARRIER_PROBE)
    .useValue(probe)
    // Tests drive TESTING accounts by hand; the CAR-04 A2 queue consumer must not settle them.
    .overrideProvider(ConnectQueueConsumer)
    .useValue({})
    .compile();
  app = module.createNestApplication();
  await app.init();
  await app.get(RbacService).ensurePlatformSeed();
  db = app.get(PrismaService);
  registry = app.get(CapabilityRegistry);
});
after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: tenants } } });
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

async function shop() {
  const id = randomUUID();
  tenants.push(id);
  await db.merchant.create({ data: { id, name: 'Capability A2 test', code: id } });
  const user = await db.user.create({
    data: {
      merchant_id: id,
      role: 'OWNER',
      status: 'active',
      full_name: 'Capability A2 test',
      email: randomUUID() + '@example.invalid',
      password_hash: 'unused',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: id, role: 'OWNER', st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      id: sid,
      merchant_id: id,
      user_id: user.id,
      device_id: sid,
      status: 'ACTIVE',
      expires_at: new Date(Date.now() + 3600000),
      session_token_hash: createHash('sha256').update(token).digest('hex'),
    },
  });
  return { id, owner: token };
}
const http = () => request(app.getHttpServer());
/** Connects a sandbox GHN account through the real CAR-02 route. */
async function connect(owner: string, shop_id: string) {
  const res = await http()
    .post('/api/v1/carrier-accounts')
    .set('Authorization', 'Bearer ' + owner)
    .set('Idempotency-Key', randomUUID())
    .send({
      carrier_code: 'GHN',
      alias: randomUUID(),
      permission_profile: 'OBSERVE',
      environment: 'sandbox',
      scope: { shop_id, warehouse_id: null },
      external_account_ref: '12345',
      credential: { token: randomBytes(32).toString('hex') },
    })
    .expect(202);
  return res.body.data.resource_id as string;
}
type TestData = { command_id: string; result: { checked_at: string } };
/** Runs a connection test; this run's earlier tests are moved out of the cooldown window first. */
async function runTest(merchant_id: string, owner: string, id: string, key = randomUUID()) {
  await db.carrierTestRequest.updateMany({
    where: { merchant_id, account_id: id },
    data: { created_at: new Date(Date.now() - 3_600_000) },
  });
  const res = await http()
    .post(`/api/v1/carrier-accounts/${id}/test`)
    .set('Authorization', 'Bearer ' + owner)
    .set('Idempotency-Key', key)
    .expect(202);
  return res.body.data as TestData;
}
type Capability = Record<string, unknown> & { capability: string };
type Row = { carrier_account_id: string; capabilities: Capability[] };
async function probed(owner: string, id: string) {
  const res = await http()
    .get('/api/v1/carrier-capabilities')
    .set('Authorization', 'Bearer ' + owner)
    .expect(200);
  const row = (res.body.data as Row[]).find((r) => r.carrier_account_id === id);
  return ['AUTHENTICATE', 'SHOP_ACCESS'].map((code) => ({
    code,
    view: row?.capabilities.find((c) => c.capability === code),
  }));
}
const expected = (code: string, support: string, level: string, data: TestData) => ({
  capability: code,
  support,
  evidence_level: level,
  source: 'CONNECTION_TEST',
  source_ref: data.command_id,
  observed_at: data.result.checked_at,
  verified_for_account: support === 'SUPPORTED',
});

test('AC-CAR-06-06 probe evidence follows the latest connection test of the account', async () => {
  const s = await shop();
  const other = await shop();
  const id = await connect(s.owner, s.id);
  next = { kind: 'AUTHENTICATED', shops: ['12345'] };
  const key = randomUUID();
  const ok = await runTest(s.id, s.owner, id, key);
  for (const { code, view } of await probed(s.owner, id))
    assert.deepEqual(view, expected(code, 'SUPPORTED', 'VERIFIED_PARTNER', ok));

  // A later transient failure decides nothing: the earlier verification no longer counts.
  next = { kind: 'TIMEOUT' };
  const timeout = await runTest(s.id, s.owner, id);
  for (const { code, view } of await probed(s.owner, id))
    assert.deepEqual(view, expected(code, 'TEMPORARILY_UNAVAILABLE', 'UNVERIFIED', timeout));

  // A rejected token disproves both; replaying the first key returns its result and writes nothing.
  next = { kind: 'REJECTED' };
  const rejected = await runTest(s.id, s.owner, id);
  const before = calls;
  await runTest(s.id, s.owner, id, key);
  assert.equal(calls, before);
  for (const { code, view } of await probed(s.owner, id))
    assert.deepEqual(view, expected(code, 'UNSUPPORTED', 'VERIFIED_PARTNER', rejected));
  assert.equal(await db.carrierCapabilityEvidence.count({ where: { merchant_id: s.id } }), 2);
  // Another tenant sees none of it.
  assert.equal(await db.carrierCapabilityEvidence.count({ where: { merchant_id: other.id } }), 0);
  const foreign = await http()
    .get('/api/v1/carrier-capabilities')
    .set('Authorization', 'Bearer ' + other.owner)
    .expect(200);
  assert.deepEqual(foreign.body.data, []);
});

test('AC-CAR-06-07 the capability check refuses before any carrier call and stays in its tenant', async () => {
  const s = await shop();
  const other = await shop();
  const sandbox = await connect(s.owner, s.id);
  const created = await db.carrierAccount.create({
    data: {
      merchant_id: s.id,
      carrier_code: 'GHN',
      label: randomUUID(),
      encrypted_credentials: randomUUID(),
      status: 'ACTIVE',
      environment: 'production',
    },
  });
  const production = created.id;
  const check = (merchant_id: string, account_id: string, capability: string) =>
    db.$transaction((tx) => registry.check(tx, { merchant_id, account_id, capability }));
  // A command makes its carrier call only when the check allows it.
  let carrierCalls = 0;
  const command = async (account_id: string, capability: string) => {
    const decision = await check(s.id, account_id, capability);
    if (decision.allowed) carrierCalls++;
    return decision;
  };
  assert.deepEqual(await command(production, 'QUOTE'), {
    allowed: false,
    outcome: 'PARTNER_CONFIRMATION_REQUIRED',
  });
  assert.deepEqual(await command(sandbox, 'SETTLEMENT_API'), {
    allowed: false,
    outcome: 'UNSUPPORTED',
  });
  assert.equal(carrierCalls, 0);
  assert.deepEqual(await command(sandbox, 'QUOTE'), { allowed: true });
  // Production evidence observed on the account lifts the refusal.
  await registry.record({
    merchant_id: s.id,
    account_id: production,
    environment: 'production',
    capability: 'QUOTE',
    support: 'SUPPORTED',
    evidence_level: 'VERIFIED_PARTNER',
    source: 'CARRIER_CALL',
    source_ref: 'cmd-' + randomUUID(),
    observed_at: new Date(),
  });
  assert.deepEqual(await command(production, 'QUOTE'), { allowed: true });
  assert.equal(carrierCalls, 2);
  // Another tenant's account is never read through the check.
  await assert.rejects(check(other.id, production, 'QUOTE'), /Invalid capability check: account/);
  await assert.rejects(check(s.id, production, 'NOT_A_CAPABILITY'), /capability$/);
});

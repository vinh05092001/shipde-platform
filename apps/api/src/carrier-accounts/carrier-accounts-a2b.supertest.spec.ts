import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import request from 'supertest';
import { Test } from '@nestjs/testing';
import type { PrismaService } from '../prisma/prisma.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { CarrierVault } from './carrier-vault';
import type { CarrierProbe, ProbeOutcome } from './carrier-probe';
import type { ConnectQueueConsumer } from './connect-consumer';
import { hasVerifiedConnection } from './verified-connection';

// FEAT-CAR-02 Slice A2b: AC-09 (test consumer), AC-10 (legacy migration), AC-11 (onboarding).
const tenants: string[] = [];
const vault = new CarrierVault(randomBytes(32));
let outcome: ProbeOutcome = { kind: 'AUTHENTICATED', shops: ['12345'] };
let probes = 0;
// Scripted stub, no network: only sandbox has an endpoint.
const probe: CarrierProbe = {
  canProbe: (env) => env === 'sandbox',
  probe: async () => (probes++, outcome),
};
const MIGRATION = join(
  __dirname,
  '../../../../prisma/migrations/20261205140000_feat_car_02_a2b_legacy_accounts/migration.sql'
);
let app: INestApplication;
let db: PrismaService;
let consumer: ConnectQueueConsumer;

before(async () => {
  const ciUrl =
    process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined;
  const url = process.env.DATABASE_URL?.trim() || ciUrl;
  const parsed = url ? URL.parse(url) : null;
  const postgres = parsed?.protocol === 'postgresql:' || parsed?.protocol === 'postgres:';
  if (!url || !postgres || !parsed?.hostname || parsed.pathname.length < 2)
    throw new Error('[FAIL_CLOSED] DATABASE_URL must be injected for CAR-02 A2b Supertests.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { CARRIER_PROBE } = await import('./carrier-probe.js');
  const { ConnectQueueConsumer } = await import('./connect-consumer.js');
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CarrierVault)
    .useValue(vault)
    .overrideProvider(CARRIER_PROBE)
    .useValue(probe)
    .compile();
  app = module.createNestApplication();
  await app.init();
  await app.get(RbacService).ensurePlatformSeed();
  db = app.get(PrismaService);
  consumer = app.get(ConnectQueueConsumer);
  consumer.onModuleDestroy();
});
after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: tenants } } });
  } finally {
    await app?.close();
  }
});

async function shop() {
  const id = randomUUID();
  tenants.push(id);
  await db.merchant.create({
    data: { id, name: 'CAR-02 A2b', code: id, legal_name: 'CAR-02 A2b', tax_code: '0312345678' },
  });
  const user = await db.user.create({
    data: {
      merchant_id: id,
      role: 'OWNER',
      status: 'active',
      full_name: 'CAR-02 A2b',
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
const connect = (s: { id: string; owner: string }, key: string, environment = 'sandbox') =>
  http()
    .post('/api/v1/carrier-accounts')
    .set('Authorization', 'Bearer ' + s.owner)
    .set('Idempotency-Key', key)
    .send({
      carrier_code: 'GHN',
      alias: 'Kho ' + key,
      permission_profile: 'OBSERVE',
      environment,
      scope: { shop_id: s.id, warehouse_id: null },
      external_account_ref: '12345',
      // One token per key, so a repeat is an exact replay of the command.
      credential: { token: createHash('sha256').update(key).digest('hex') },
    });
const step4 = async (owner: string) => {
  const res = await http()
    .get('/api/v1/onboarding')
    .set('Authorization', 'Bearer ' + owner);
  assert.equal(res.status, 200);
  const steps = res.body.data.steps as { id: string; status: string }[];
  return Object.fromEntries(steps.map((s) => [s.id, s.status]));
};
const complete4 = (owner: string) =>
  http()
    .post('/api/v1/onboarding/steps/CARRIER_ACCOUNT/complete')
    .set('Authorization', 'Bearer ' + owner)
    .send({});

test('AC-CAR-02-09 a closed service accepts no connect; an open one hands off each command once', async () => {
  const s = await shop();
  const closed = await connect(s, randomUUID(), 'production').expect(503);
  assert.equal(closed.body.error.code, 'CARRIER_VERIFICATION_UNAVAILABLE');
  assert.equal(await db.carrierAccount.count({ where: { merchant_id: s.id } }), 0);
  assert.equal(await db.carrierTestRequest.count({ where: { merchant_id: s.id } }), 0);

  outcome = { kind: 'UNAVAILABLE' };
  const key = randomUUID();
  const accepted = (await connect(s, key).expect(202)).body.data;
  await connect(s, key).expect(202);
  const before = probes;
  assert.deepEqual(await consumer.run({ merchantId: s.id }), {
    claimed: 1,
    recorded: 1,
    lost: 0,
    failed: 0,
  });
  assert.equal((await consumer.run({ merchantId: s.id })).claimed, 0);
  assert.equal(probes, before + 1);
  const row = await db.carrierTestRequest.findFirstOrThrow({
    where: { merchant_id: s.id, id: accepted.command_id },
  });
  assert.equal(row.status, 'FAILED');
  // No provider success is inferred: the account is still unverified and onboarding stays open.
  const account = await db.carrierAccount.findFirstOrThrow({
    where: { merchant_id: s.id, id: accepted.resource_id },
  });
  assert.equal(account.status, 'TESTING');
  assert.equal(await hasVerifiedConnection(db, s.id, null), false);
});

test('AC-CAR-02-10 legacy rows survive a rerun of the migration and alias is unique per carrier', async () => {
  const s = await shop();
  const legacy = randomUUID();
  await db.carrierAccount.create({
    data: {
      id: legacy,
      merchant_id: s.id,
      carrier_code: 'GHN',
      label: 'Legacy GHN',
      tier: 'L2_EXECUTE',
      status: 'active',
      encrypted_credentials: JSON.stringify({ token: 'synthetic-legacy-fixture' }),
    },
  });
  await db.carrierCallEvent.create({
    data: {
      merchant_id: s.id,
      account_id: legacy,
      operation: 'LEGACY',
      outcome: 'SUCCEEDED',
      latency_ms: 1,
    },
  });
  const statements = readFileSync(MIGRATION, 'utf8')
    .replace(/--.*$/gm, '')
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);
  // Applied twice on the live table and rolled back, so other suites never see the backfill.
  const seen = await db
    .$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '10s'`;
      const runs = [];
      for (let i = 0; i < 2; i++) {
        for (const statement of statements) await tx.$executeRaw(Prisma.raw(statement));
        runs.push(await tx.carrierAccount.findFirstOrThrow({ where: { id: legacy } }));
      }
      throw Object.assign(new Error('rollback'), { runs });
    })
    .catch((err: { runs?: unknown[] }) => err.runs as { status: string; legacy_status: string }[]);
  assert.equal(seen?.length, 2);
  for (const row of seen) {
    assert.equal(row.status, 'DRAFT');
    assert.equal(row.legacy_status, 'active');
  }
  assert.equal(
    await db.carrierCallEvent.count({ where: { merchant_id: s.id, account_id: legacy } }),
    1
  );
  // Legacy tier/status prove nothing: no evidence, nothing to claim.
  assert.equal(await hasVerifiedConnection(db, s.id, null), false);
  assert.equal((await consumer.run({ merchantId: s.id })).claimed, 0);

  // Duplicate alias: the key is tenant + carrier + alias.
  const base = { merchant_id: s.id, label: 'Kho chung', encrypted_credentials: 'x' };
  await db.carrierAccount.create({ data: { ...base, carrier_code: 'GHN' } });
  await db.carrierAccount.create({ data: { ...base, carrier_code: 'GHTK' } });
  await assert.rejects(db.carrierAccount.create({ data: { ...base, carrier_code: 'GHN' } }), {
    code: 'P2002',
  });
  const other = await shop();
  await db.carrierAccount.create({ data: { ...base, merchant_id: other.id, carrier_code: 'GHN' } });
});

test('AC-CAR-02-11 onboarding step 4 unlocks only after a passed test, and a reset re-locks it', async () => {
  const s = await shop();
  outcome = { kind: 'AUTHENTICATED', shops: ['12345'] };
  await connect(s, randomUUID()).expect(202);
  // Saved and queued only: neither GET nor an explicit completion counts it.
  assert.notEqual((await step4(s.owner)).CARRIER_ACCOUNT, 'COMPLETED');
  const refused = await complete4(s.owner).expect(400);
  assert.equal(refused.body.error.code, 'CARRIER_VERIFICATION_REQUIRED');
  assert.equal((await step4(s.owner)).TEST_ORDER, 'BLOCKED');

  assert.equal((await consumer.run({ merchantId: s.id })).recorded, 1);
  assert.equal((await step4(s.owner)).CARRIER_ACCOUNT, 'COMPLETED');
  await complete4(s.owner).expect(200);

  // A reset makes the earlier evidence stale, including the stored completion.
  await http()
    .post('/api/v1/onboarding/reset')
    .set('Authorization', 'Bearer ' + s.owner)
    .expect(200);
  assert.notEqual((await step4(s.owner)).CARRIER_ACCOUNT, 'COMPLETED');
  await complete4(s.owner).expect(400);
});

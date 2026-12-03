import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { validateNotificationEnvelope } from '@shipde/contracts';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { CarrierCallInput, CarrierCallRecorder } from './carrier-call-recorder';
import type * as Retention from './call-retention';
import type * as Outages from './outage-incidents';
import { HEALTH_POLICY } from './health-policy';

const tenants: string[] = [];
let app: INestApplication;
let db: PrismaService;
let recorder: CarrierCallRecorder;
let outages: typeof Outages;
let retention: typeof Retention;

before(async () => {
  // CI copies .env.example without exporting DATABASE_URL; that database is the runner's own.
  const ciUrl =
    process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined;
  const url = process.env.DATABASE_URL?.trim() || ciUrl;
  if (!url) throw new Error('[FAIL_CLOSED] DATABASE_URL must be injected for health Supertests.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { CarrierCallRecorder } = await import('./carrier-call-recorder.js');
  const { CarrierHealthMaintenance } = await import('./carrier-health-maintenance.js');
  outages = await import('./outage-incidents.js');
  retention = await import('./call-retention.js');
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = module.createNestApplication();
  await app.init();
  await app.get(RbacService).ensurePlatformSeed();
  db = app.get(PrismaService);
  recorder = app.get(CarrierCallRecorder);
  // Tests drive the sweep and the purge themselves; the timer must not interleave with them.
  app.get(CarrierHealthMaintenance).onModuleDestroy();
});
after(async () => {
  try {
    if (db) {
      const keys = tenants.map((id) => ({
        idempotency_key: { startsWith: `com09:outbox:${id}:` },
      }));
      if (keys.length) await db.outboxEvent.deleteMany({ where: { OR: keys } });
      await db.merchant.deleteMany({ where: { id: { in: tenants } } });
    }
  } finally {
    await app?.close();
  }
});

async function shop() {
  const id = randomUUID();
  tenants.push(id);
  await db.merchant.create({ data: { id, name: 'Health A2 test', code: id } });
  const user = await db.user.create({
    data: {
      merchant_id: id,
      role: 'OWNER',
      status: 'active',
      full_name: 'Health A2 test',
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
async function account(merchant_id: string) {
  const row = await db.carrierAccount.create({
    data: {
      merchant_id,
      carrier_code: 'GHN',
      label: randomUUID(),
      encrypted_credentials: randomUUID(),
      status: 'TESTING',
      environment: 'sandbox',
    },
  });
  return row.id;
}
const ago = (minutes: number) => new Date(Date.now() - minutes * 60000);
async function calls(
  merchant_id: string,
  account_id: string,
  n: number,
  patch: Partial<CarrierCallInput>
) {
  const base = { operation: 'QUOTE', outcome: 'SUCCEEDED', latency_ms: 200 } as const;
  for (let i = 0; i < n; i++) await recorder.record({ merchant_id, account_id, ...base, ...patch });
}
async function get(token: string, path: string) {
  const res = await request(app.getHttpServer())
    .get('/api/v1' + path)
    .set('Authorization', 'Bearer ' + token)
    .expect(200);
  return res.body as { data: Record<string, unknown>[] };
}
async function incidentEvents(merchant: string) {
  const rows = await db.outboxEvent.findMany({
    where: { idempotency_key: { startsWith: `com09:outbox:${merchant}:EVT-COM-09-04:` } },
    orderBy: { created_at: 'asc' },
  });
  for (const r of rows) assert.equal(validateNotificationEnvelope(r.payload).valid, true);
  return rows.map((r) => r.payload as { is_resolution: boolean; payload: { incident_id: string } });
}

test('AC-CAR-07-06 the account list health equals the health view status', async () => {
  const s = await shop();
  const [down, healthy, idle] = [await account(s.id), await account(s.id), await account(s.id)];
  await calls(s.id, down, 5, { outcome: 'TEMPORARILY_UNAVAILABLE', occurred_at: ago(1) });
  await calls(s.id, healthy, 5, { occurred_at: ago(1) });

  const view = new Map(
    (await get(s.owner, '/carrier-health')).data.map((r) => [r.carrier_account_id, r.status])
  );
  const list = new Map((await get(s.owner, '/carrier-accounts')).data.map((r) => [r.id, r.health]));
  assert.deepEqual(
    [down, healthy, idle].map((id) => [list.get(id), view.get(id)]),
    [
      ['DOWN', 'DOWN'],
      ['HEALTHY', 'HEALTHY'],
      ['UNKNOWN', 'UNKNOWN'],
    ]
  );
});

test('AC-CAR-07-07 one EVT-COM-09-04 incident per outage, a new id after recovery', async () => {
  const s = await shop();
  const acct = await account(s.id);
  await calls(s.id, acct, 5, { outcome: 'OUTCOME_UNKNOWN', occurred_at: ago(1) });
  // The sweep (scoped to this suite's tenant) finds the outage; a direct reconcile racing it must
  // not announce it again.
  assert.deepEqual(await outages.sweepOutages(db, { merchants: [s.id] }), {
    opened: 1,
    resolved: 0,
    failed: 0,
  });
  await outages.reconcileOutages(db, s.id, [acct]);
  await outages.reconcileOutages(db, s.id, [acct]);
  let events = await incidentEvents(s.id);
  assert.deepEqual(
    events.map((e) => e.is_resolution),
    [false]
  );
  const first = events[0].payload.incident_id;

  // The worker has delivered the opening notice; only then may its resolution follow (D8).
  await db.outboxEvent.updateMany({
    where: { idempotency_key: { startsWith: `com09:outbox:${s.id}:EVT-COM-09-04:notify:` } },
    data: { status: 'PUBLISHED', published_at: new Date() },
  });
  // Recovery needs calls answered after the incident opened (database clock, as the sweep uses).
  const { opened_at } = await db.carrierOutageIncident.findUniqueOrThrow({ where: { id: first } });
  await calls(s.id, acct, 20, { occurred_at: new Date(opened_at.getTime() + 1) });
  assert.deepEqual(await outages.reconcileOutages(db, s.id, [acct]), { opened: 0, resolved: 1 });
  await calls(s.id, acct, 40, { outcome: 'TEMPORARILY_UNAVAILABLE', occurred_at: ago(0.2) });
  assert.deepEqual(await outages.reconcileOutages(db, s.id, [acct]), { opened: 1, resolved: 0 });

  events = await incidentEvents(s.id);
  assert.deepEqual(
    events.map((e) => [e.is_resolution, e.payload.incident_id === first]),
    [
      [false, true],
      [true, true],
      [false, false],
    ]
  );
  const incidents = await db.carrierOutageIncident.findMany({
    where: { merchant_id: s.id },
    orderBy: { opened_at: 'asc' },
  });
  assert.deepEqual(
    incidents.map((i) => [i.id, i.resolved_at === null]),
    [
      [first, false],
      [events[2].payload.incident_id, true],
    ]
  );
});

test('AC-CAR-07-08 retention deletes events past the lookback in bounded batches', async () => {
  const s = await shop();
  const acct = await account(s.id);
  const lookbackMinutes = HEALTH_POLICY.lookbackHours * 60;
  // Every purge below is scoped to this suite's tenant, so other suites' rows are never touched.
  const expired = {
    outcome: 'OUTCOME_UNKNOWN',
    occurred_at: ago(lookbackMinutes + 14400),
  } as const;
  await calls(s.id, acct, 3, expired);
  await calls(s.id, acct, 1, {
    outcome: 'TEMPORARILY_UNAVAILABLE',
    occurred_at: ago(lookbackMinutes - 60),
  });
  await calls(s.id, acct, 2, { occurred_at: ago(2) });
  const before = (await get(s.owner, '/carrier-health')).data;
  const old = { merchant_id: s.id, occurred_at: { lte: ago(lookbackMinutes) } };

  const only = { batch: 2, merchants: [s.id] };
  assert.equal(await retention.purgeExpiredCallEvents(db, { ...only, maxBatches: 1 }), 2);
  assert.equal(await db.carrierCallEvent.count({ where: old }), 1);
  assert.equal(await retention.purgeExpiredCallEvents(db, { ...only, maxBatches: 1000 }), 1);
  assert.equal(await db.carrierCallEvent.count({ where: old }), 0);
  assert.equal(await db.carrierCallEvent.count({ where: { merchant_id: s.id } }), 3);

  const afterPurge = (await get(s.owner, '/carrier-health')).data;
  // Freshness is an age and grows between the two reads; every other field must stay equal.
  const strip = (rows: Record<string, unknown>[]) =>
    rows.map((r) => ({ ...r, data_freshness_seconds: null }));
  assert.deepEqual(strip(afterPurge), strip(before));
});

import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import type { ShipmentStatusEnum } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { CarrierIsolationService } from '../carrier-isolation/carrier-isolation.service';
import { CarrierCallRecorder } from '../carrier-health/carrier-call-recorder';
import { DEFAULT_TRACKING_POLL } from '@shipde/config';
import { takePermit, releasePermit } from './poll-permits';
import type { TrackingPoller } from './tracking-poller';
import type { PolledEvent, PollResult, PollTarget, TrackingSource } from './tracking-source';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const MIN = 60_000;
let app: INestApplication;
let db: PrismaService;
let poller: TrackingPoller;
const ids: Record<string, string> = {};
const codes: Record<string, string> = {};
const accounts: Record<string, string> = {};
const scans = new Map<string, PolledEvent[]>();
const calls: string[] = [];
const ago = (minutes: number) => new Date(Date.now() - minutes * MIN);
/** A3: a raw status no GHN version maps, unique per run so the platform queue row is ours. */
const unknownRaw = `unmapped-${randomUUID()}`;

/** A deterministic carrier: account `down` is unavailable, other waybills answer their history. */
const source: TrackingSource = {
  carriers: ['GHN'],
  track: (target: PollTarget): Promise<PollResult> => {
    calls.push(target.tracking_code);
    if (target.carrier_account_id === accounts.down)
      return Promise.resolve({ kind: 'UNAVAILABLE' });
    const events = scans.get(target.tracking_code);
    return Promise.resolve(events ? { kind: 'EVENTS', events } : { kind: 'NOT_FOUND' });
  },
};

async function account(merchant: string, key: string) {
  const row = await db.carrierAccount.create({
    data: { merchant_id: merchant, carrier_code: 'GHN', label: key, encrypted_credentials: 'x' },
  });
  accounts[key] = row.id;
}

async function shipment(merchant: string, key: string, acct: string, status: ShipmentStatusEnum) {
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
  const row = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: accounts[acct],
      tracking_code: `TRK${randomUUID().replaceAll('-', '').toUpperCase()}`,
      current_status: status,
    },
  });
  ids[key] = row.id;
  codes[key] = row.tracking_code;
}

const state = (key: string) =>
  db.trackingPollState.findUnique({ where: { shipment_id: ids[key] } });
const eventsOf = (key: string) =>
  db.shipmentEvent.findMany({ where: { shipment_id: ids[key] }, orderBy: { occurred_at: 'asc' } });
const callsFor = (key: string) => calls.filter((code) => code === codes[key]).length;
const makeDue = (key: string) =>
  db.trackingPollState.update({
    where: { shipment_id: ids[key] },
    data: { next_poll_at: new Date(Date.now() - 1000) },
  });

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
    throw new Error('[FAIL_CLOSED] Tracking poll tests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { TRACKING_SOURCE } = await import('./tracking-source.js');
  const { TrackingPoller } = await import('./tracking-poller.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(TRACKING_SOURCE)
    .useValue(source)
    .compile();
  app = fixture.createNestApplication();
  await app.init();
  db = app.get(PrismaService);
  poller = app.get(TrackingPoller);
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Tracking poll shop' })),
  });
  await account(shop, 'up');
  await account(shop, 'down');
  await account(other, 'foreign');
  await shipment(shop, 'history', 'up', 'PICKING');
  await shipment(shop, 'webhooked', 'up', 'IN_TRANSIT');
  await shipment(shop, 'done', 'up', 'IN_TRANSIT');
  await shipment(shop, 'draft', 'up', 'DRAFT');
  await shipment(shop, 'outage', 'down', 'IN_TRANSIT');
  await shipment(other, 'foreign', 'foreign', 'IN_TRANSIT');
  // Points at the other shop's account: the foreign key allows it, the poller must not.
  await shipment(shop, 'misowned', 'foreign', 'IN_TRANSIT');
  const picked = ago(120);
  scans.set(codes.history, [
    { raw_status: 'ready_to_pick', occurred_at: picked },
    { raw_status: 'transporting', occurred_at: ago(60) },
    { raw_status: unknownRaw, occurred_at: ago(30) },
  ]);
  scans.set(codes.webhooked, [{ raw_status: 'picked', occurred_at: picked }]);
  scans.set(codes.done, [{ raw_status: 'delivered', occurred_at: ago(10) }]);
  scans.set(codes.foreign, [{ raw_status: 'picked', occurred_at: picked }]);
  await db.shipmentEvent.create({
    data: {
      shipment_id: ids.webhooked,
      raw_status: 'picked',
      normalized_status: 'PICKING',
      occurred_at: picked,
      source: 'WEBHOOK',
    },
  });
});

after(async () => {
  try {
    if (db) {
      await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
      await db.trackingUnmappedStatus.deleteMany({ where: { raw_status: unknownRaw } });
    }
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('AC-TRK-02-01/04 a first run backfills history as POLLING events; unmapped scans are counted', async () => {
  const out = await poller.run({ merchantId: shop });
  assert.equal(out.claimed, 4, 'history, webhooked, done and outage; never the DRAFT');
  const history = await eventsOf('history');
  assert.deepEqual(
    history.map((e) => [e.raw_status, e.normalized_status, e.source]),
    [
      ['ready_to_pick', 'PICKING', 'POLLING'],
      ['transporting', 'IN_TRANSIT', 'POLLING'],
    ]
  );
  const polled = await state('history');
  assert.equal(polled?.last_outcome, 'SUCCEEDED');
  assert.equal(polled?.last_unmapped, 1);
  assert.equal(polled?.claim_token, null);
  assert.ok(polled?.next_poll_at && polled.next_poll_at.getTime() > Date.now() + 50 * MIN);
  assert.equal(await state('draft'), null);
  assert.equal(await state('foreign'), null, 'the shop-scoped run never touches another shop');
  assert.equal(await state('misowned'), null, 'another shop account is never dispatched');
});

test('AC-TRK-02-02 a scan already stored by webhook or an earlier poll is never stored twice', async () => {
  const webhooked = await eventsOf('webhooked');
  assert.deepEqual(
    webhooked.map((e) => e.source),
    ['WEBHOOK']
  );
  scans.get(codes.history)!.push({ raw_status: 'delivering', occurred_at: ago(5) });
  await makeDue('history');
  const out = await poller.run({ merchantId: shop });
  assert.equal(out.stored, 1);
  assert.equal((await eventsOf('history')).length, 3);
});

test('AC-TRK-02-15 an unmapped raw status is queued once per carrier, counted per answer, with no tenant data', async () => {
  // The history shipment answered twice (AC-01, AC-02), both times with the unmapped scan.
  const rows = await db.trackingUnmappedStatus.findMany({ where: { raw_status: unknownRaw } });
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.carrier_code, 'GHN');
  assert.equal(row.seen_count, 2);
  assert.equal(row.last_reason, 'RAW_STATUS_NOT_MAPPED');
  assert.ok(row.last_seen_at.getTime() >= row.first_seen_at.getTime());
  assert.deepEqual(
    Object.keys(row).sort(),
    [
      'carrier_code',
      'first_seen_at',
      'id',
      'last_reason',
      'last_seen_at',
      'raw_status',
      'seen_count',
    ],
    'no shop, shipment or tracking column'
  );
  assert.equal(
    (await eventsOf('history')).filter((e) => e.raw_status === unknownRaw).length,
    0,
    'never stored as an event'
  );
});

test('AC-TRK-02-03 one account outage backs off that account only', async () => {
  const outage = await state('outage');
  assert.equal(outage?.last_outcome, 'UNAVAILABLE');
  assert.equal(outage?.consecutive_failures, 1);
  const health = await db.carrierCallEvent.findMany({
    where: { merchant_id: shop, account_id: accounts.down, operation: 'TRACKING_POLL' },
  });
  assert.deepEqual(
    health.map((h) => h.outcome),
    ['TEMPORARILY_UNAVAILABLE']
  );
  assert.equal((await state('webhooked'))?.last_outcome, 'SUCCEEDED');
});

test('AC-TRK-02-05 a delivered shipment is final and never polled again', async () => {
  const done = await state('done');
  assert.equal(done?.last_outcome, 'FINAL');
  assert.equal(done?.next_poll_at, null);
  const before = callsFor('done');
  await poller.run({ merchantId: shop });
  assert.equal(callsFor('done'), before);
});

test('AC-TRK-02-06 concurrent runs poll one due shipment once', async () => {
  await makeDue('webhooked');
  const before = callsFor('webhooked');
  const { TrackingPoller } = await import('./tracking-poller.js');
  let started!: () => void;
  let release!: () => void;
  const calling = new Promise<void>((resolve) => {
    started = resolve;
  });
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const replica = new TrackingPoller(
    db,
    new CarrierIsolationService(),
    app.get(CarrierCallRecorder),
    {
      carriers: source.carriers,
      track: async (target, signal) => {
        started();
        await hold;
        return source.track(target, signal);
      },
    }
  );
  const first = replica.run({ merchantId: shop });
  try {
    await Promise.race([calling, first.then(() => assert.fail('first replica never dispatched'))]);
    assert.equal(
      (await poller.run({ merchantId: shop })).claimed,
      0,
      'live lease on the other replica'
    );
  } finally {
    release();
    await first;
  }
  assert.equal((await first).claimed, 1);
  assert.equal(callsFor('webhooked'), before + 1);
  assert.equal((await eventsOf('webhooked')).length, 1);
});

test('cluster carrier permits serialize contenders and enforce cooldown after release', async () => {
  const config = {
    ...DEFAULT_TRACKING_POLL,
    TRACKING_POLL_CARRIER_RPS: 1,
    TRACKING_POLL_CARRIER_CONCURRENCY: 1,
  };
  const attempts = await Promise.all([takePermit(db, 'JT', config), takePermit(db, 'JT', config)]);
  const acquired = attempts.filter((permit) => permit !== null);
  assert.equal(acquired.length, 1);
  const [permit] = acquired;
  try {
    await releasePermit(db, 'JT', { ...permit, token: randomUUID() }, 1000);
    assert.equal(await takePermit(db, 'JT', config), null, 'only the owner can release a slot');
  } finally {
    await releasePermit(db, 'JT', permit, 0);
  }
  assert.equal(await takePermit(db, 'JT', config), null, 'release retains the call-start cooldown');
});

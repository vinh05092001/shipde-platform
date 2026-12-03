import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { CarrierCallRecorder } from '../carrier-health/carrier-call-recorder';
import { CarrierIsolationService } from '../carrier-isolation/carrier-isolation.service';
import type { PrismaService } from '../prisma/prisma.service';
import { checkResult, failuresAfter, nextDelayMs } from './poll-policy';
import { TrackingPoller, type PollShipment } from './tracking-poller';
import type { PolledEvent, PollResult, PollTarget, TrackingSource } from './tracking-source';

const MIN = 60_000;
const NOW = Date.now();
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * MIN);

type Track = (target: PollTarget, signal: AbortSignal) => Promise<PollResult>;

function source(track: Track): TrackingSource & { calls: string[] } {
  const calls: string[] = [];
  return {
    carriers: ['GHN'],
    calls,
    track: (target, signal) => {
      calls.push(target.tracking_code);
      return track(target, signal);
    },
  };
}

function recorder() {
  const health: { account_id: string; outcome: string }[] = [];
  const calls = {
    recordBestEffort: (event: { account_id: string; outcome: string }) => {
      health.push({ account_id: event.account_id, outcome: event.outcome });
      return Promise.resolve(true);
    },
  } as unknown as CarrierCallRecorder;
  return { calls, health };
}

const shipment = (accountId: string, code: string): PollShipment => ({
  id: randomUUID(),
  merchant_id: randomUUID(),
  carrier_account_id: accountId,
  carrier_code: 'GHN',
  tracking_code: code,
  current_status: 'IN_TRANSIT',
  failures: 0,
});

/** A database double: claims the given shipments and records every event insert and schedule. */
function fakeDb(rows: PollShipment[], latest: string | null = null) {
  const inserts: { data: Record<string, unknown>[]; skipDuplicates: boolean }[] = [];
  const schedules: unknown[][] = [];
  const tx = {
    shipmentEvent: {
      createMany: (args: { data: Record<string, unknown>[]; skipDuplicates: boolean }) => {
        inserts.push(args);
        return Promise.resolve({ count: args.data.length });
      },
      findFirst: () => Promise.resolve(latest ? { normalized_status: latest } : null),
    },
    $executeRaw: (_strings: TemplateStringsArray, ...values: unknown[]) => {
      schedules.push(values);
      return Promise.resolve(1);
    },
  };
  const db = {
    $executeRaw: () => Promise.resolve(0),
    $queryRaw: () =>
      Promise.resolve(rows.map((r) => ({ shipment_id: r.id, consecutive_failures: r.failures }))),
    shipment: { findMany: () => Promise.resolve(rows.map(({ failures: _f, ...row }) => row)) },
    $transaction: (run: (t: typeof tx) => unknown) => run(tx),
  };
  return { db: db as unknown as PrismaService, inserts, schedules };
}

function poller(src: TrackingSource, db: PrismaService, policy = {}) {
  const { calls, health } = recorder();
  const isolation = new CarrierIsolationService(policy);
  return { poller: new TrackingPoller(db, isolation, calls, src), health };
}

test('AC-TRK-02-04 an adapter answer is checked, copied and stripped of unmapped and repeated scans', () => {
  const occurred = at(30);
  const checked = checkResult(
    {
      kind: 'EVENTS',
      events: [
        { raw_status: 'picked', status: 'PICKING', occurred_at: occurred },
        { raw_status: 'picked', status: 'PICKING', occurred_at: new Date(occurred.getTime()) },
        { raw_status: 'weird-new-code', status: null, occurred_at: at(10) },
      ],
    },
    NOW
  );
  assert.equal(checked.kind, 'EVENTS');
  assert.ok(checked.kind === 'EVENTS');
  assert.deepEqual(checked.events, [
    { raw_status: 'picked', normalized_status: 'PICKING', occurred_at: occurred },
  ]);
  assert.notEqual(checked.events[0].occurred_at, occurred, 'a fresh Date, not the adapter object');
  assert.equal(checked.unmapped, 1);
  const bad = (event: Record<string, unknown>) =>
    checkResult({ kind: 'EVENTS', events: [event] }, NOW).kind;
  const ok = { raw_status: 'x', status: 'IN_TRANSIT', occurred_at: at(1) };
  assert.equal(bad(ok), 'EVENTS');
  for (const event of [
    { ...ok, status: 'DRAFT' },
    { ...ok, status: 'in_transit' },
    { ...ok, raw_status: '' },
    { ...ok, raw_status: 'a\u0000b' },
    { ...ok, raw_status: 'x'.repeat(129) },
    { ...ok, raw_status: '\uD800' },
    { ...ok, occurred_at: '2026-12-03T08:00:00Z' },
    { ...ok, occurred_at: new Date(NOW + 11 * MIN) },
    { ...ok, occurred_at: new Date(Number.NaN) },
  ])
    assert.equal(bad(event), 'INVALID_RESPONSE');
  assert.equal(bad({ ...ok, raw_status: 'ồ'.repeat(128) }), 'EVENTS', 'code points, not units');
  assert.equal(
    checkResult({ kind: 'EVENTS', events: Array(501).fill(ok) }, NOW).kind,
    'INVALID_RESPONSE'
  );
  assert.equal(checkResult({ kind: 'MAYBE' }, NOW).kind, 'INVALID_RESPONSE');
  assert.equal(checkResult(null, NOW).kind, 'INVALID_RESPONSE');
  assert.equal(checkResult({ kind: 'NOT_FOUND' }, NOW).kind, 'NOT_FOUND');
});

test('AC-TRK-02-03 failures back off exponentially to six hours; deferral keeps the count', () => {
  assert.deepEqual(
    [1, 2, 3, 4, 7, 50].map((n) => nextDelayMs('UNAVAILABLE', n)! / MIN),
    [5, 10, 20, 40, 320, 360]
  );
  assert.equal(nextDelayMs('REJECTED', 1), 360 * MIN);
  assert.equal(nextDelayMs('SUCCEEDED', 0), 60 * MIN);
  assert.equal(nextDelayMs('DEFERRED', 3, 5_000), MIN);
  assert.equal(nextDelayMs('DEFERRED', 3, 90_000), 90_000);
  assert.equal(nextDelayMs('FINAL', 0), null);
  assert.equal(failuresAfter('TIMEOUT', 2), 3);
  assert.equal(failuresAfter('DEFERRED', 2), 2);
  assert.equal(failuresAfter('SUCCEEDED', 9), 0);
});

test('AC-TRK-02-03 an open circuit defers one account without a call; another account still polls', async () => {
  const down = randomUUID();
  const up = randomUUID();
  const src = source((target) =>
    Promise.resolve(
      target.carrier_account_id === down
        ? { kind: 'UNAVAILABLE' }
        : {
            kind: 'EVENTS',
            events: [{ raw_status: 'r', status: 'IN_TRANSIT', occurred_at: at(5) }],
          }
    )
  );
  const { poller: p, health } = poller(src, fakeDb([]).db, { failureThreshold: 1 });
  const first = shipment(down, 'DOWN1');
  assert.equal((await p.poll(first)).outcome, 'UNAVAILABLE');
  const second = await p.poll({ ...shipment(down, 'DOWN2'), merchant_id: first.merchant_id });
  assert.equal(second.outcome, 'DEFERRED');
  assert.ok(second.retryAfterMs > 0);
  assert.deepEqual(src.calls, ['DOWN1'], 'the open circuit made no second call');
  assert.equal((await p.poll(shipment(up, 'UP1'))).outcome, 'SUCCEEDED');
  assert.deepEqual(
    health.map((h) => h.outcome),
    ['TEMPORARILY_UNAVAILABLE', 'SUCCEEDED'],
    'a refused call is not a connector call'
  );
});

test('AC-TRK-02-03 a hung carrier call times out as OUTCOME_UNKNOWN; a throwing adapter is unavailable', async () => {
  const hung = source(
    (_t, signal) =>
      new Promise((resolve) =>
        signal.addEventListener('abort', () => resolve({ kind: 'NOT_FOUND' }))
      )
  );
  const a = poller(hung, fakeDb([]).db, { timeoutMs: 20 });
  assert.equal((await a.poller.poll(shipment(randomUUID(), 'HUNG'))).outcome, 'TIMEOUT');
  assert.deepEqual(
    a.health.map((h) => h.outcome),
    ['OUTCOME_UNKNOWN']
  );
  const broken = source(() => Promise.reject(new TypeError('token=secret')));
  const b = poller(broken, fakeDb([]).db);
  const logged: string[] = [];
  const original = console.error;
  console.error = (line: string) => logged.push(line);
  try {
    assert.equal((await b.poller.poll(shipment(randomUUID(), 'BROKEN'))).outcome, 'UNAVAILABLE');
  } finally {
    console.error = original;
  }
  assert.equal(logged.length, 1);
  assert.match(logged[0], /TypeError/);
  assert.doesNotMatch(logged[0], /secret/);
});

test('AC-TRK-02-03 a slow account never delays another account in the same run', async () => {
  const slow = randomUUID();
  const fast = randomUUID();
  let release!: () => void;
  const fastPolled = new Promise<void>((resolve) => (release = resolve));
  const src = source(async (target) => {
    if (target.carrier_account_id === slow) await fastPolled;
    else release();
    return { kind: 'EVENTS', events: [] };
  });
  // Rows list the slow account first: run sequentially, its call would time out.
  const rows = [shipment(slow, 'SLOW'), shipment(fast, 'FAST')];
  const { poller: p } = poller(src, fakeDb(rows).db, { timeoutMs: 500 });
  const out = await p.run();
  assert.equal(out.claimed, 2);
  assert.deepEqual(out.outcomes, { SUCCEEDED: 2 });
});

test('AC-TRK-02-01/02/05 events are appended idempotently as POLLING; a final latest status ends polling', async () => {
  const row = shipment(randomUUID(), 'HIST');
  const events: PolledEvent[] = [
    { raw_status: 'picked', status: 'PICKING', occurred_at: at(90) },
    { raw_status: 'delivered', status: 'DELIVERED', occurred_at: at(5) },
  ];
  const src = source(() => Promise.resolve({ kind: 'EVENTS', events } as PollResult));
  const fake = fakeDb([row], 'DELIVERED');
  const out = await poller(src, fake.db).poller.run();
  assert.equal(out.stored, 2);
  assert.deepEqual(out.outcomes, { FINAL: 1 });
  assert.equal(fake.inserts.length, 1);
  assert.equal(fake.inserts[0].skipDuplicates, true);
  assert.deepEqual(
    fake.inserts[0].data.map((e) => [e.shipment_id, e.raw_status, e.normalized_status, e.source]),
    [
      [row.id, 'picked', 'PICKING', 'POLLING'],
      [row.id, 'delivered', 'DELIVERED', 'POLLING'],
    ]
  );
  assert.ok(fake.schedules[0].includes('FINAL'));
  assert.ok(fake.schedules[0].includes(out.runId), 'only the run holding the lease writes');
  // An unmapped scan left on a delivered shipment keeps a 6-hourly re-check instead of FINAL.
  events.push({ raw_status: 'odd', status: null, occurred_at: at(50) });
  const pending = fakeDb([row], 'DELIVERED');
  assert.deepEqual((await poller(src, pending.db).poller.run()).outcomes, { SUCCEEDED: 1 });
  const delay = pending.schedules[0].flatMap((v) => (v as { values?: unknown[] })?.values ?? [v]);
  assert.ok(delay.includes(6 * 60 * MIN));
});

test('AC-TRK-02-05 no source carrier means no query and no call; a malformed shop scope is refused', async () => {
  const none = { carriers: [], track: () => assert.fail('no call') } as unknown as TrackingSource;
  const untouchable = new Proxy({}, { get: () => assert.fail('no database access') });
  const { poller: p } = poller(none, untouchable as PrismaService);
  assert.deepEqual((await p.run()).claimed, 0);
  await assert.rejects(p.run({ merchantId: "x' OR 1=1" }), /merchantId/);
});

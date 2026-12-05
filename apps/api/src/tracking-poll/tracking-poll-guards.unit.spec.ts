import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { pollFilter } from './poll-store';
import type { PollResult } from './tracking-source';
import { at, fakeDb, MIN, poller, shipment, source } from './tracking-poll.support.spec';

/** FEAT-TRK-02 review round 1: lease, ownership, unmapped re-check, tick overlap and fixed bounds. */
const scan = (raw: string): PollResult => ({
  kind: 'EVENTS',
  events: [{ raw_status: raw, occurred_at: at(5) }],
});

test('AC-TRK-02-06 a run whose lease was taken over writes no event and no schedule', async () => {
  const fake = fakeDb([shipment(randomUUID(), 'LOST')], { held: false });
  const out = await poller(
    source(() => Promise.resolve(scan('late'))),
    fake.db
  ).poller.run();
  assert.equal(out.lost, 1);
  assert.deepEqual(out.outcomes, {});
  assert.equal(fake.inserts.length, 0, 'a stale scan never reaches the timeline');
  assert.equal(fake.schedules.length, 0);
});

test('AC-TRK-02-07 a shipment pointing at another shop account is never dispatched', async () => {
  const row = shipment(randomUUID(), 'MISOWNED');
  const src = source(() => Promise.resolve(scan('x')));
  const fake = fakeDb([row], { foreign: new Set([row.id]) });
  await poller(src, fake.db).poller.run();
  assert.deepEqual(src.calls, []);
  assert.equal(fake.inserts.length, 0);
  // Seeding and claiming compare the account's shop and carrier with the shipment's.
  assert.match(pollFilter(['GHN'], undefined, []).sql, /a\.merchant_id = s\.merchant_id/);
});

test('AC-TRK-02-05 a shipment recorded final is skipped even with unmapped scans; the count stays (A3 D22)', async () => {
  const waiting = {
    ...shipment(randomUUID(), 'WAIT'),
    current_status: 'DELIVERED' as const,
    unmapped: 3,
  };
  const done = { ...shipment(randomUUID(), 'DONE'), current_status: 'DELIVERED' as const };
  const src = source(() => Promise.resolve({ kind: 'UNAVAILABLE' }));
  const fake = fakeDb([waiting, done]);
  const out = await poller(src, fake.db).poller.run();
  assert.deepEqual(src.calls, [], 'no later version can map old scans, so no call');
  assert.deepEqual(out.outcomes, { SKIPPED: 2 });
  assert.ok(fake.schedules[0].includes(3), 'a skip keeps the unmapped count');
  // A failed poll of a moving shipment also keeps its count (D6).
  const moving = { ...shipment(randomUUID(), 'MOVING'), unmapped: 2 };
  const failed = fakeDb([moving]);
  assert.deepEqual((await poller(src, failed.db).poller.run()).outcomes, { UNAVAILABLE: 1 });
  assert.ok(failed.schedules[0].includes(2));
  assert.equal(failed.queued.length, 0, 'a failed poll queues nothing');
});

test('AC-TRK-02-03 a tick during a slow account run polls other accounts at once', async () => {
  const slow = shipment(randomUUID(), 'SLOW');
  const fast = shipment(randomUUID(), 'FAST');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const src = source(async (target) => {
    if (target.tracking_code === 'SLOW') await gate;
    return { kind: 'EVENTS', events: [] };
  });
  const fake = fakeDb([], { batches: [[slow], [fast]] });
  const { poller: p } = poller(src, fake.db, { timeoutMs: 5_000 });
  const first = p.tick();
  await new Promise((r) => setTimeout(r, 20));
  const second = await p.tick();
  assert.deepEqual(second?.outcomes, { SUCCEEDED: 1 }, 'the second tick was not suppressed');
  assert.ok(fake.claims[1].includes(slow.carrier_account_id), 'the busy account is excluded');
  release();
  assert.deepEqual((await first)?.outcomes, { SUCCEEDED: 1 });
});

test('AC-TRK-02-06 callers cannot widen the batch or shorten the lease', async () => {
  const fake = fakeDb([]);
  const loose = { merchantId: randomUUID(), limits: { batchSize: 51, seedSize: 200, leaseMs: 0 } };
  await poller(
    source(() => Promise.resolve(scan('x'))),
    fake.db
  ).poller.run(loose);
  assert.ok(fake.claims[0].includes(50) && fake.claims[0].includes(15 * MIN));
  assert.ok(!fake.claims[0].includes(51) && !fake.claims[0].includes(0));
});

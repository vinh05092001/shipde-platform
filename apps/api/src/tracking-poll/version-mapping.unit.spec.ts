import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { Prisma } from '@prisma/client';
import { CANONICAL_TRACKING_STATUSES } from '../tracking-status-mapping/status-mapper';
import type { PollResult } from './tracking-source';
import {
  at,
  fakeDb,
  GOLDEN_GHN,
  poller,
  shipment,
  source,
  type FakeVersion,
} from './tracking-poll.support.spec';
import { queueUnmapped } from './unmapped-queue';
import { STORED_STATUS } from './version-mapping';

/** FEAT-TRK-02 A3: polled scans mapped through FEAT-TRK-03 versions; unmapped ones queued. */
const answer = (events: { raw_status: string; occurred_at: unknown }[]): PollResult =>
  ({ kind: 'EVENTS', events }) as PollResult;

test('AC-TRK-02-14 each scan maps through the version in force at its own instant (D18, D19)', async () => {
  const later: FakeVersion = {
    version: 'GHN-2',
    effectiveFrom: at(60),
    entries: { ...GOLDEN_GHN.entries, picked: 'READY_TO_PICK' },
  };
  const row = shipment(randomUUID(), 'MAP');
  const long = 'x'.repeat(101);
  const src = source(() =>
    Promise.resolve(
      answer([
        // The adapter's own opinion (DELIVERED) is never read.
        { raw_status: 'picked', status: 'DELIVERED', occurred_at: at(90) } as never,
        { raw_status: 'picked', occurred_at: at(60) },
        { raw_status: 'delivery_fail', occurred_at: at(40) },
        { raw_status: 'delivered', occurred_at: at(20) },
        { raw_status: long, occurred_at: at(10) },
      ])
    )
  );
  const fake = fakeDb([row], { versions: [GOLDEN_GHN, later] });
  const out = await poller(src, fake.db).poller.run();
  assert.deepEqual(
    fake.inserts[0].data.map((e) => [e.raw_status, e.normalized_status, e.source]),
    [
      ['picked', 'IN_TRANSIT', 'POLLING'], // before GHN-2: golden PICKED
      ['picked', 'PICKING', 'POLLING'], // at GHN-2's start: the later version (READY_TO_PICK)
      ['delivery_fail', 'IN_TRANSIT', 'POLLING'], // DELIVERY_FAILED is never OUT_FOR_DELIVERY
      ['delivered', 'DELIVERED', 'POLLING'],
    ]
  );
  assert.equal(out.unmapped, 1, 'a raw status longer than any key is unmapped');
  assert.deepEqual(
    fake.keyReads,
    [['picked', 'delivery_fail', 'delivered']],
    'one entry read for the distinct raw statuses that can be keys'
  );
  // D19 is complete and never stores DRAFT.
  for (const status of CANONICAL_TRACKING_STATUSES) {
    assert.ok(STORED_STATUS[status] && STORED_STATUS[status] !== 'DRAFT', status);
  }
  assert.equal(Object.keys(STORED_STATUS).length, CANONICAL_TRACKING_STATUSES.length);
});

test('AC-TRK-02-15 unmapped raw statuses are queued per carrier, never stored, with no tenant data (D20, D21)', async () => {
  const rows = [shipment(randomUUID(), 'Q1'), shipment(randomUUID(), 'Q2')];
  const src = source(() =>
    Promise.resolve(
      answer([
        { raw_status: 'mystery', occurred_at: at(30) },
        { raw_status: 'mystery', occurred_at: at(20) },
        { raw_status: 'another', occurred_at: at(25) },
        { raw_status: 'transporting', occurred_at: at(10) },
      ])
    )
  );
  const fake = fakeDb(rows);
  const out = await poller(src, fake.db).poller.run();
  assert.equal(out.unmapped, 6);
  assert.equal(fake.queued.length, 2, 'one upsert per answer');
  for (const values of fake.queued) {
    assert.deepEqual(values, [
      'GHN',
      'another',
      'RAW_STATUS_NOT_MAPPED',
      'GHN',
      'mystery',
      'RAW_STATUS_NOT_MAPPED',
    ]);
    for (const r of rows)
      for (const value of [r.id, r.merchant_id, r.tracking_code, r.carrier_account_id])
        assert.ok(!values.includes(value), 'no shop, shipment or tracking data');
  }
  assert.ok(fake.inserts.every((i) => i.data.every((e) => e.raw_status === 'transporting')));
  // A carrier with no version at all: NO_EFFECTIVE_VERSION, nothing stored.
  const none = fakeDb([shipment(randomUUID(), 'Q3')], { versions: [] });
  await poller(src, none.db).poller.run();
  assert.equal(none.inserts.length, 0);
  assert.deepEqual(none.queued[0], [
    'GHN',
    'another',
    'NO_EFFECTIVE_VERSION',
    'GHN',
    'mystery',
    'NO_EFFECTIVE_VERSION',
    'GHN',
    'transporting',
    'NO_EFFECTIVE_VERSION',
  ]);
  // The statement: ordered rows, one ON CONFLICT upsert, capped count, monotonic last_seen_at.
  let sql = '';
  let bound: unknown[] = [];
  const tx = {
    $executeRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      sql = strings.join('?');
      bound = values;
      return Promise.resolve(2);
    },
  } as unknown as Prisma.TransactionClient;
  await queueUnmapped(
    tx,
    'GHN',
    new Map([
      ['b', 'RAW_STATUS_NOT_MAPPED'],
      ['a', 'NO_EFFECTIVE_VERSION'],
    ])
  );
  assert.match(sql, /ON CONFLICT \(carrier_code, raw_status\) DO UPDATE/);
  assert.match(sql, /GREATEST\(tracking_unmapped_statuses\.last_seen_at, now\(\)\)/);
  assert.match(sql, /seen_count < 2147483647/);
  assert.match(JSON.stringify(bound), /"a".*"b"/, 'rows in raw-status order');
});

test('AC-TRK-02-16 a lost lease or a malformed answer queues nothing and stores nothing (D21)', async () => {
  const src = source(() =>
    Promise.resolve(answer([{ raw_status: 'mystery', occurred_at: at(5) }]))
  );
  const lost = fakeDb([shipment(randomUUID(), 'LOST')], { held: false });
  assert.equal((await poller(src, lost.db).poller.run()).lost, 1);
  assert.deepEqual([lost.queued.length, lost.inserts.length, lost.schedules.length], [0, 0, 0]);
  assert.equal(lost.keyReads.length, 0, 'no mapping read before the lease check');
  const malformed = source(() =>
    Promise.resolve(
      answer([
        { raw_status: 'mystery', occurred_at: at(5) },
        { raw_status: 'delivered', occurred_at: 'yesterday' },
      ])
    )
  );
  const bad = fakeDb([shipment(randomUUID(), 'BAD')]);
  const out = await poller(malformed, bad.db).poller.run();
  assert.deepEqual(out.outcomes, { INVALID_RESPONSE: 1 });
  assert.deepEqual([bad.queued.length, bad.inserts.length, bad.keyReads.length], [0, 0, 0]);
});

test('AC-TRK-02-17 a final newest scan ends polling even with an unmapped scan; the count is kept (D22)', async () => {
  const src = source(() =>
    Promise.resolve(
      answer([
        { raw_status: 'mystery', occurred_at: at(30) },
        { raw_status: 'delivered', occurred_at: at(10) },
      ])
    )
  );
  const fake = fakeDb([shipment(randomUUID(), 'FIN')], { latest: 'DELIVERED' });
  const out = await poller(src, fake.db).poller.run();
  assert.deepEqual(out.outcomes, { FINAL: 1 });
  assert.equal(fake.queued.length, 1);
  const schedule = fake.schedules[0];
  assert.ok(schedule.includes('FINAL'));
  assert.equal(schedule.at(-3), 1, 'last_unmapped holds the count');
});

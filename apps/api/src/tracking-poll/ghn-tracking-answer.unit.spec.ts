import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ghnAnswer } from './ghn-tracking-answer';
import { rfc3339 } from './rfc3339';
import { fakeDb, poller, shipment, source } from './tracking-poll.support.spec';

/** FEAT-TRK-02 A2: GHN scan times (D10) against the D7 year-2000 cutoff. No network, no database. */
test('AC-TRK-02-10 RFC 3339 instants are strict', () => {
  assert.equal(rfc3339('2026-12-01T01:02:03+07:00')?.toISOString(), '2026-11-30T18:02:03.000Z');
  assert.equal(
    rfc3339('2026-12-01T01:02:03.1234567890Z')?.toISOString(),
    '2026-12-01T01:02:03.123Z',
    'RFC 3339 allows any number of fractional digits'
  );
  assert.equal(rfc3339('2026-12-01T01:02:03.9999999999999999999999Z')?.getUTCMilliseconds(), 999);
  for (const bad of [
    '2026-02-29T00:00:00Z',
    '0100-02-29T00:00:00Z',
    '2026-12-01T24:00:00Z',
    '2026-12-01 00:00:00Z',
    '2026-12-01T00:00:00+24:00',
    '2026-12-01T00:00:00',
    '2026-12-01T00:00:00.Z',
  ]) {
    assert.equal(rfc3339(bad), null, bad);
  }
});

/** Date.UTC maps years 0-99 to 1900-1999; 0000 is a Gregorian leap year (1900 is not). */
const YEARS = {
  '0099-12-31T23:30:00.1234567890-01:00': '0100-01-01T00:30:00.123Z',
  '0000-02-29T00:00:00Z': '0000-02-29T00:00:00.000Z',
  '1999-12-31T23:59:59Z': '1999-12-31T23:59:59.000Z',
  '2000-01-01T00:00:00+01:00': '1999-12-31T23:00:00.000Z',
  '2000-01-01T00:00:00Z': '2000-01-01T00:00:00.000Z',
};

test('AC-TRK-02-10 years 0000-0099 stay exact; GHN scans before 2000 store nothing (D7)', async () => {
  for (const [when, iso] of Object.entries(YEARS)) {
    assert.equal(rfc3339(when)?.toISOString(), iso, when);
    const body = {
      code: 200,
      data: { order_code: 'LBK7XQ', log: [{ status: 'lost', updated_date: when }] },
    };
    const fake = fakeDb([shipment(randomUUID(), 'LBK7XQ')]);
    const src = source((target) => Promise.resolve(ghnAnswer(body, target.tracking_code)));
    const { outcomes } = await poller(src, fake.db).poller.run();
    const kept = iso.startsWith('2000');
    assert.deepEqual(outcomes, kept ? { SUCCEEDED: 1 } : { INVALID_RESPONSE: 1 }, when);
    assert.equal(fake.inserts.length, kept ? 1 : 0, when);
  }
});

test('AC-TRK-02-10 review round 3 repro: lowercase t/z (RFC 3339 §5.6) stores the GHN scan', async () => {
  const body = {
    code: 200,
    data: {
      order_code: 'LBK7XQ',
      log: [{ status: 'delivered', updated_date: '2026-12-01t01:02:03z' }],
    },
  };
  assert.deepEqual(ghnAnswer(body, 'LBK7XQ'), {
    kind: 'EVENTS',
    events: [{ raw_status: 'delivered', occurred_at: new Date('2026-12-01T01:02:03Z') }],
  });
  const fake = fakeDb([shipment(randomUUID(), 'LBK7XQ')]);
  const src = source((target) => Promise.resolve(ghnAnswer(body, target.tracking_code)));
  const { outcomes } = await poller(src, fake.db).poller.run();
  assert.deepEqual(outcomes, { SUCCEEDED: 1 });
  assert.equal(fake.inserts.length, 1);
  assert.equal(fake.inserts[0].data[0].normalized_status, 'DELIVERED', 'mapped by the version');
});

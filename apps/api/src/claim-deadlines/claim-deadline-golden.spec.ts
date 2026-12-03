import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CLAIM_TIME_ZONE,
  computeDeadline,
  coversDay,
  localDate,
  parseInstant,
} from './claim-deadline';

/**
 * FEAT-CLM-01 golden examples (D3, D4), fixed before the implementation. Each row is a trigger
 * instant as a carrier reports it, the policy's whole calendar days, and the expected local trigger
 * day, last local day and last instant in Asia/Ho_Chi_Minh (UTC+07:00, no daylight saving).
 */
const DEADLINE_GOLDEN = [
  {
    name: 'afternoon in Viet Nam, 30 days',
    at: '2026-12-01T10:00:00Z',
    days: 30,
    trigger: '2026-12-01',
    last: '2026-12-31',
    deadline_at: '2026-12-31T16:59:59.999Z',
  },
  {
    name: 'UTC evening is already the next local day',
    at: '2026-11-30T18:30:00Z',
    days: 7,
    trigger: '2026-12-01',
    last: '2026-12-08',
    deadline_at: '2026-12-08T16:59:59.999Z',
  },
  {
    name: 'last millisecond before local midnight stays on its day',
    at: '2026-11-30T16:59:59.999Z',
    days: 1,
    trigger: '2026-11-30',
    last: '2026-12-01',
    deadline_at: '2026-12-01T16:59:59.999Z',
  },
  {
    name: 'local midnight starts the next day',
    at: '2026-11-30T17:00:00Z',
    days: 1,
    trigger: '2026-12-01',
    last: '2026-12-02',
    deadline_at: '2026-12-02T16:59:59.999Z',
  },
  {
    name: 'an explicit +07:00 offset is the same instant',
    at: '2026-12-01T23:30:00+07:00',
    days: 10,
    trigger: '2026-12-01',
    last: '2026-12-11',
    deadline_at: '2026-12-11T16:59:59.999Z',
  },
  {
    name: 'a negative offset is converted before the local day is taken',
    at: '2026-12-01T12:30:00-05:00',
    days: 2,
    trigger: '2026-12-02',
    last: '2026-12-04',
    deadline_at: '2026-12-04T16:59:59.999Z',
  },
  {
    name: 'leap year: 28 February plus one day is 29 February',
    at: '2028-02-28T05:00:00Z',
    days: 1,
    trigger: '2028-02-28',
    last: '2028-02-29',
    deadline_at: '2028-02-29T16:59:59.999Z',
  },
  {
    name: 'common year: 28 February plus one day is 1 March',
    at: '2027-02-28T05:00:00Z',
    days: 1,
    trigger: '2027-02-28',
    last: '2027-03-01',
    deadline_at: '2027-03-01T16:59:59.999Z',
  },
  {
    name: 'local new year, the longest policy (365 days)',
    at: '2026-12-31T20:00:00Z',
    days: 365,
    trigger: '2027-01-01',
    last: '2028-01-01',
    deadline_at: '2028-01-01T16:59:59.999Z',
  },
  {
    name: 'a nanosecond fraction is cut to milliseconds, never rounded up',
    at: '2026-11-30T16:59:59.999999999Z',
    days: 3,
    trigger: '2026-11-30',
    last: '2026-12-03',
    deadline_at: '2026-12-03T16:59:59.999Z',
  },
  {
    name: 'a fraction longer than nine digits is cut too (review mq1)',
    at: '2026-11-30T16:59:59.9999999999Z',
    days: 3,
    trigger: '2026-11-30',
    last: '2026-12-03',
    deadline_at: '2026-12-03T16:59:59.999Z',
  },
] as const;

/** Policy coverage on the local trigger day: both effective bounds are inclusive. */
const COVERAGE_GOLDEN = [
  { day: '2026-12-01', from: '2026-12-01', to: '2026-12-31', covered: true },
  { day: '2026-12-31', from: '2026-12-01', to: '2026-12-31', covered: true },
  { day: '2026-11-30', from: '2026-12-01', to: '2026-12-31', covered: false },
  { day: '2027-01-01', from: '2026-12-01', to: '2026-12-31', covered: false },
  { day: '2030-06-15', from: '2026-12-01', to: null, covered: true },
] as const;

/** The local day as the platform time zone database names it, to check the fixed offset. */
const intlDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: CLAIM_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

for (const row of DEADLINE_GOLDEN) {
  test(`AC-CLM-01-01 golden: ${row.name}`, () => {
    const instant = parseInstant(row.at);
    assert.ok(instant, 'golden instant parses');
    assert.equal(localDate(instant), row.trigger);
    assert.equal(intlDay.format(instant), row.trigger);
    assert.deepEqual(computeDeadline(instant, row.days), {
      trigger_local_date: row.trigger,
      deadline_local_date: row.last,
      deadline_at: row.deadline_at,
    });
    // The last instant is still on the last local day; one millisecond later is the next day.
    const last = new Date(row.deadline_at);
    assert.equal(intlDay.format(last), row.last);
    assert.notEqual(intlDay.format(new Date(last.getTime() + 1)), row.last);
  });
}

test('AC-CLM-01-01 golden: effective bounds are inclusive and an open end never closes', () => {
  for (const row of COVERAGE_GOLDEN) {
    const policy = {
      effective_from: new Date(`${row.from}T00:00:00Z`),
      effective_to: row.to ? new Date(`${row.to}T00:00:00Z`) : null,
    };
    assert.equal(coversDay(policy, row.day), row.covered, `${row.day} in ${row.from}..${row.to}`);
  }
});

test('AC-CLM-01-04 only strict RFC 3339 instants on real calendar days parse', () => {
  for (const ok of ['2026-12-01T10:00:00Z', '2026-12-01t10:00:00z', '2028-02-29T00:00:00+07:00'])
    assert.ok(parseInstant(ok), ok);
  for (const bad of [
    '2026-02-30T10:00:00Z',
    '2027-02-29T10:00:00Z',
    '2026-13-01T10:00:00Z',
    '2026-12-01T24:00:00Z',
    '2026-12-01T10:60:00Z',
    '2026-12-31T23:59:60Z',
    '2026-12-01T10:00:00',
    '2026-12-01 10:00:00Z',
    '2026-12-01T10:00:00.Z',
    '2026-12-01T10:00:00+24:00',
    '2026-12-01T10:00:00+0700',
    '2026-12-01',
    '1999-12-31T16:59:59Z',
    ' 2026-12-01T10:00:00Z',
    '',
    1764583200000,
    null,
  ])
    assert.equal(parseInstant(bad), null, String(bad));
});

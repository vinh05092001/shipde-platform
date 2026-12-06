import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  classifyMissingStatement,
  MISSING_STATEMENT_STATES,
  type MissingStatementInput,
} from './missing-statement-classifier';
import { predictMilestones, type SettlementTerms } from './settlement-milestones';

const DAY = 86_400_000;
const POLICY = '7b0d8a3e-2f4c-4c1e-9a55-0d6b2e1f3a10';
// Tuesday and Friday closes at 17:00 Asia/Ho_Chi_Minh, eligible 2 days after delivery, 3 business days lag.
const TERMS: SettlementTerms = Object.freeze({
  policy_version_id: POLICY,
  eligibility_days_after_delivery: 2,
  batch_weekdays: Object.freeze([2, 5]),
  batch_cutoff_time: '17:00',
  transfer_lag_business_days: 3,
  holidays: Object.freeze([]),
});
const DELIVERED = new Date('2026-12-01T10:00:00+07:00'); // Tuesday

function terms(patch: Partial<Record<keyof SettlementTerms, unknown>>): SettlementTerms {
  return { ...TERMS, ...patch } as SettlementTerms;
}

/** A sparse array of `length` with only `entries` set (holes elsewhere), as a decoded JSON could never produce. */
function sparse<T>(length: number, entries: Readonly<Record<number, T>>): T[] {
  return Object.assign(new Array<T>(length), entries);
}

function milestones(deliveredAt: Date, t: SettlementTerms) {
  const p = predictMilestones(deliveredAt, t);
  assert.ok(p.ok, 'prediction must succeed');
  return p.milestones;
}

test('AC-MIS-01-01 predicts A, B and C in Asia/Ho_Chi_Minh with the business-day lag', () => {
  assert.deepEqual(milestones(DELIVERED, TERMS), {
    a: '2026-12-03T03:00:00.000Z', // Thu 10:00 local
    b: '2026-12-04T10:00:00.000Z', // Fri 17:00 local
    c: '2026-12-09T17:00:00.000Z', // end of Wed 9 (Mon, Tue, Wed)
  });
  // Weekend close: Saturday 23:59, one business day lag skips Sunday.
  const saturday = terms({
    eligibility_days_after_delivery: 0,
    batch_weekdays: [6],
    batch_cutoff_time: '23:59',
    transfer_lag_business_days: 1,
  });
  assert.deepEqual(milestones(new Date('2026-12-03T08:00:00+07:00'), saturday), {
    a: '2026-12-03T01:00:00.000Z',
    b: '2026-12-05T16:59:00.000Z',
    c: '2026-12-07T17:00:00.000Z',
  });
  // Delivered 01:00 local Friday (still Thursday in UTC); the 00:30 Friday close has passed.
  const early = terms({
    eligibility_days_after_delivery: 0,
    batch_weekdays: [5],
    batch_cutoff_time: '00:30',
    transfer_lag_business_days: 0,
  });
  assert.deepEqual(milestones(new Date('2026-12-03T18:00:00Z'), early), {
    a: '2026-12-03T18:00:00.000Z',
    b: '2026-12-10T17:30:00.000Z',
    c: '2026-12-11T17:00:00.000Z',
  });
});

test('AC-MIS-01-02 holidays close no batch and do not count as business days; B is strictly after A', () => {
  const withHolidays = terms({ holidays: ['2026-12-04', '2026-12-08', '2026-12-15'] });
  assert.deepEqual(milestones(DELIVERED, withHolidays), {
    a: '2026-12-03T03:00:00.000Z',
    b: '2026-12-11T10:00:00.000Z', // Fri 4 and Tue 8 are holidays
    c: '2026-12-17T17:00:00.000Z', // Mon 14, Wed 16, Thu 17 (Tue 15 holiday)
  });
  const atCutoff = terms({ eligibility_days_after_delivery: 0, transfer_lag_business_days: 0 });
  assert.deepEqual(milestones(new Date('2026-12-04T17:00:00+07:00'), atCutoff), {
    a: '2026-12-04T10:00:00.000Z',
    b: '2026-12-08T10:00:00.000Z',
    c: '2026-12-08T17:00:00.000Z',
  });
  // Sixty holidays on every Monday still leave the 61st Monday as the close.
  const mondays = Array.from({ length: 60 }, (_, i) =>
    new Date(Date.UTC(2026, 11, 7) + i * 7 * DAY).toISOString().slice(0, 10)
  );
  const blocked = terms({
    eligibility_days_after_delivery: 0,
    batch_weekdays: [1],
    holidays: mondays,
    transfer_lag_business_days: 0,
  });
  const b = new Date(Date.UTC(2026, 11, 7) + 60 * 7 * DAY + 10 * 3_600_000).toISOString();
  assert.equal(milestones(DELIVERED, blocked).b, b);
});

function input(patch: Partial<MissingStatementInput>): MissingStatementInput {
  return {
    now: DELIVERED,
    delivered_at: DELIVERED,
    terms: TERMS,
    has_statement_line: false,
    valid_exclusion: false,
    ...patch,
  };
}

test('AC-MIS-01-03 walks a waybill without a statement line through the time-based states', () => {
  const m = milestones(DELIVERED, TERMS);
  const at = (iso: string, delta = 0) => new Date(Date.parse(iso) + delta);
  const cases: Array<[Date, string]> = [
    [at(m.a, -1), 'NOT_ELIGIBLE'],
    [at(m.a), 'ELIGIBLE_WAITING_BATCH'],
    [at(m.b, -1), 'ELIGIBLE_WAITING_BATCH'],
    [at(m.b), 'BATCH_CLOSED_WAITING_TRANSFER'],
    [at(m.c, -1), 'BATCH_CLOSED_WAITING_TRANSFER'],
    [at(m.c), 'OVERDUE_MISSING_COD_SUSPECTED'],
  ];
  for (const [now, state] of cases) {
    const result = classifyMissingStatement(input({ now }));
    assert.equal(result?.state, state, now.toISOString());
    assert.equal(result?.policy_version_id, POLICY);
    assert.deepEqual(result?.milestones, m);
    assert.ok(Object.isFrozen(result));
  }
  assert.equal(classifyMissingStatement(input({ now: at(m.c), has_statement_line: true })), null);
  assert.equal(MISSING_STATEMENT_STATES.length, 6);
});

test('AC-MIS-01-04 a proven account-level exclusion applies from batch close only', () => {
  const m = milestones(DELIVERED, TERMS);
  const states = [Date.parse(m.a), Date.parse(m.b), Date.parse(m.c) + DAY].map(
    (ms) => classifyMissingStatement(input({ now: new Date(ms), valid_exclusion: true }))?.state
  );
  assert.deepEqual(states, ['ELIGIBLE_WAITING_BATCH', 'VALID_EXCLUSION', 'VALID_EXCLUSION']);
});

test('AC-MIS-01-05 any milestone that cannot be calculated is DATA_INCOMPLETE, never overdue', () => {
  const late = new Date('2027-06-01T00:00:00Z');
  const cases: Array<[Partial<MissingStatementInput>, string]> = [
    [{ delivered_at: null }, 'NO_DELIVERY_TIME'],
    [{ delivered_at: new Date('not a date') }, 'NO_DELIVERY_TIME'],
    [{ terms: null }, 'NO_SETTLEMENT_POLICY'],
    [{ terms: terms({ batch_cutoff_time: '24:00' }) }, 'INVALID_SETTLEMENT_POLICY'],
    [{ terms: terms({ batch_weekdays: [] }) }, 'INVALID_SETTLEMENT_POLICY'],
    [{ terms: terms({ batch_weekdays: [0] }) }, 'INVALID_SETTLEMENT_POLICY'],
    [{ terms: terms({ batch_weekdays: [2, 2] }) }, 'INVALID_SETTLEMENT_POLICY'],
    [{ terms: terms({ eligibility_days_after_delivery: 1.5 }) }, 'INVALID_SETTLEMENT_POLICY'],
    [{ terms: terms({ transfer_lag_business_days: 31 }) }, 'INVALID_SETTLEMENT_POLICY'],
    [{ terms: terms({ holidays: ['2026-02-30'] }) }, 'INVALID_SETTLEMENT_POLICY'],
    [{ terms: terms({ holidays: ['2026-12-04', '2026-12-04'] }) }, 'INVALID_SETTLEMENT_POLICY'],
    [
      {
        terms: terms({
          holidays: Array.from({ length: 61 }, (_, i) =>
            new Date(Date.UTC(2027, 0, 1) + i * DAY).toISOString().slice(0, 10)
          ),
        }),
      },
      'INVALID_SETTLEMENT_POLICY',
    ],
    [{ terms: terms({ policy_version_id: '' }) }, 'INVALID_SETTLEMENT_POLICY'],
    // Holes are skipped by every()/map()/some() but counted by new Set(): they must fail closed.
    [{ terms: terms({ holidays: sparse<string>(1, {}) }) }, 'INVALID_SETTLEMENT_POLICY'],
    [{ terms: terms({ holidays: sparse(2, { 0: '2026-12-04' }) }) }, 'INVALID_SETTLEMENT_POLICY'],
    [{ terms: terms({ batch_weekdays: sparse(2, { 0: 2 }) }) }, 'INVALID_SETTLEMENT_POLICY'],
    [{ terms: terms({ batch_weekdays: sparse<number>(1, {}) }) }, 'INVALID_SETTLEMENT_POLICY'],
    // A hole must not be filled from an inherited index: only own elements count.
    [
      { terms: terms({ batch_weekdays: Object.setPrototypeOf(new Array<number>(1), [2]) }) },
      'INVALID_SETTLEMENT_POLICY',
    ],
    [
      { terms: terms({ holidays: Object.setPrototypeOf(new Array<string>(1), ['2026-12-04']) }) },
      'INVALID_SETTLEMENT_POLICY',
    ],
  ];
  for (const [patch, reason] of cases) {
    const result = classifyMissingStatement(input({ now: late, ...patch }));
    assert.equal(result?.state, 'DATA_INCOMPLETE', reason);
    assert.equal(result?.reason_code, reason);
    assert.equal(result?.milestones, null);
  }
  assert.throws(() => classifyMissingStatement(input({ now: new Date(Number.NaN) })), TypeError);
});
test('a closed cutoff without committed remittance evidence is incomplete', () => {
  const result = classifyMissingStatement({
    delivered_at: new Date('2026-12-01T00:00:00Z'),
    terms: {
      policy_version_id: 'approved-policy',
      eligibility_days_after_delivery: 0,
      batch_weekdays: [1, 2, 3, 4, 5, 6, 7],
      batch_cutoff_time: '17:00',
      transfer_lag_business_days: 0,
      holidays: [],
    },
    now: new Date('2026-12-03T00:00:00Z'),
    has_statement_line: false,
    valid_exclusion: false,
    remittance: null,
  });
  assert.equal(result?.state, 'DATA_INCOMPLETE');
  assert.equal(result?.reason_code, 'NO_LOCKED_REMITTANCE');
});

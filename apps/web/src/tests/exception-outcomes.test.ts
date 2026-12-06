import assert from 'node:assert/strict';
import {
  buildOutcomesPath,
  decodeExceptionOutcomes,
  EXCEPTION_OUTCOMES_PATH,
  EXCEPTION_TYPES,
  formatDurationSeconds,
  formatRescueRate,
} from '../features/exception-outcomes/exception-outcomes-api';

const CORR = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const FROM = '2026-11-05T10:00:00.000Z';
const TO = '2026-12-05T10:00:00.000Z';

function counts(
  open: number,
  rescued: number,
  returned: number,
  unresolved: number,
  avgSeconds: number | null = 3600
) {
  const resolved = rescued + returned + unresolved;
  return {
    cases: open + resolved,
    open,
    rescued,
    returned,
    unresolved,
    resolved,
    rescue_rate_bps: resolved === 0 ? null : Math.floor((rescued * 10000) / resolved),
    avg_seconds_to_outcome: resolved === 0 ? null : avgSeconds,
  };
}

function validBody() {
  return {
    data: {
      window: { from: FROM, to: TO },
      totals: { ...counts(3, 5, 2, 1, 5400), prevented_returns: 4 },
      by_type: [
        { exception_type: 'PICKUP_DELAY', ...counts(1, 1, 0, 0, 1800) },
        { exception_type: 'STUCK_IN_TRANSIT', ...counts(1, 0, 0, 1, 7200) },
        { exception_type: 'DELIVERY_FAIL', ...counts(1, 4, 2, 0, 6000) },
        { exception_type: 'STATUS_MISMATCH', ...counts(0, 0, 0, 0, null) },
      ],
    },
    meta: { correlation_id: CORR, evaluated_at: TO },
  };
}

// Valid payload decodes cleanly.
const ok = decodeExceptionOutcomes(validBody());
assert.ok(ok);
assert.equal(ok.metrics.totals.prevented_returns, 4);
assert.equal(ok.metrics.by_type.length, EXCEPTION_TYPES.length);

// Empty cohort (all zeros, null rate/duration) decodes cleanly.
const empty = validBody();
empty.data.totals = { ...counts(0, 0, 0, 0, null), prevented_returns: 0 };
empty.data.by_type = EXCEPTION_TYPES.map((exception_type) => ({
  exception_type,
  ...counts(0, 0, 0, 0, null),
}));
assert.ok(decodeExceptionOutcomes(empty));

// Rejects arithmetic mismatches, wrong order, extra keys and bad timestamps.
const badSum = validBody();
badSum.data.totals.cases = 999;
assert.equal(decodeExceptionOutcomes(badSum), null);

const badRate = validBody();
badRate.data.totals.rescue_rate_bps = 10001;
assert.equal(decodeExceptionOutcomes(badRate), null);

const badPrevented = validBody();
badPrevented.data.totals.prevented_returns = 6;
assert.equal(decodeExceptionOutcomes(badPrevented), null);

const badOrder = validBody();
badOrder.data.by_type.reverse();
assert.equal(decodeExceptionOutcomes(badOrder), null);

const badDate = validBody();
badDate.meta.evaluated_at = '2026-02-30T10:00:00Z';
assert.equal(decodeExceptionOutcomes(badDate), null);

assert.equal(decodeExceptionOutcomes({ ...validBody(), extra: 1 }), null);

// Path builder and formatters.
const anchor = new Date('2026-12-05T12:00:00.000Z');
assert.equal(buildOutcomesPath('default', anchor), EXCEPTION_OUTCOMES_PATH);
assert.equal(
  buildOutcomesPath('7d', anchor),
  `${EXCEPTION_OUTCOMES_PATH}?from=2026-11-28T12%3A00%3A00.000Z&to=2026-12-05T12%3A00%3A00.000Z`
);
assert.equal(
  buildOutcomesPath('30d', anchor),
  `${EXCEPTION_OUTCOMES_PATH}?from=2026-11-05T12%3A00%3A00.000Z&to=2026-12-05T12%3A00%3A00.000Z`
);
assert.equal(
  buildOutcomesPath('90d', anchor),
  `${EXCEPTION_OUTCOMES_PATH}?from=2026-09-06T12%3A00%3A00.000Z&to=2026-12-05T12%3A00%3A00.000Z`
);
assert.equal(formatRescueRate(null), 'Chưa có dữ liệu');
assert.equal(formatRescueRate(6250), '62,5%');
assert.equal(formatDurationSeconds(null), 'Chưa có dữ liệu');
assert.equal(formatDurationSeconds(45), '45 giây');
assert.equal(formatDurationSeconds(900), '15 phút');
assert.equal(formatDurationSeconds(5400), '1 giờ 30 phút');
assert.equal(formatDurationSeconds(90000), '1 ngày 1 giờ');

console.log('exception-outcomes tests passed');

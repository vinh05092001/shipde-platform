import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeWorkbox, isTimestamp } from '@/features/exceptions/exceptions-api';
import { formatAge, formatDateTime } from '@/features/exceptions/labels';

// FEAT-EXC-02 Slice B (D11), review round 5: one strict RFC 3339 parser for every date-time in
// the feature. Date.UTC mapped years 0000-0099 to 19xx, so '0099-01-02T03:04:05Z' was rejected.
const VALID = [
  '0000-01-01T00:00:00Z',
  '0000-02-29T12:00:00Z', // year 0 is a leap year (divisible by 400)
  '0099-01-02T03:04:05Z',
  '0096-02-29T00:00:00Z',
  '0100-02-28T23:59:59Z',
  '1900-02-28T00:00:00Z',
  '2000-02-29T00:00:00Z',
  '2024-02-29T23:59:59.999999Z',
  '2026-12-03T10:00:00+07:00',
  '2026-12-03t10:00:00z',
  '2026-12-03T10:00:00.5-23:59',
  '9999-12-31T23:59:59Z',
  '2026-04-30T00:00:00Z',
];

const INVALID = [
  '0100-02-29T00:00:00Z', // 100 is not a leap year
  '1900-02-29T00:00:00Z',
  '2026-02-29T00:00:00Z',
  '0099-02-29T00:00:00Z',
  '2026-02-30T00:00:00Z',
  '2026-04-31T00:00:00Z',
  '2026-13-01T00:00:00Z',
  '2026-00-10T00:00:00Z',
  '2026-01-00T00:00:00Z',
  '2026-01-01T24:00:00Z',
  '2026-01-01T23:60:00Z',
  '2026-12-31T23:59:60Z', // leap second (D11)
  '2026-01-01T00:00:00+24:00',
  '2026-01-01T00:00:00+07:60',
  '2026-01-01T00:00:00',
  '2026-01-01 00:00:00Z',
  '2026-01-01T00:00:00.Z',
  '10000-01-01T00:00:00Z',
  '026-01-01T00:00:00Z',
  '2026-1-01T00:00:00Z',
  '2026-01-01T00:00:00+0700',
  '',
  12,
  null,
];

test('accepts every valid RFC 3339 date-time, years 0000-9999 included', () => {
  for (const v of VALID) assert.equal(isTimestamp(v), true, v);
});

test('rejects impossible calendar days, out-of-range times and offsets, and non-strings', () => {
  for (const v of INVALID) assert.equal(isTimestamp(v), false, String(v));
});

test('the decoder accepts early years and rejects what the parser rejects', () => {
  const item = {
    id: '11111111-1111-4111-8111-111111111111',
    shipment_id: '22222222-2222-4222-8222-222222222222',
    tracking_code: 'GHN123',
    carrier_code: 'GHN',
    shipment_status: 'IN_TRANSIT',
    exception_type: 'DELIVERY_FAIL',
    status: 'OPEN',
    cod_amount: 0,
    assigned_to: null,
    warehouse_id: null,
    branch_id: null,
    priority_score: 1,
    deadline_at: '0100-03-01T00:00:00Z',
    due_state: 'OVERDUE',
    failed_attempts: 0,
    created_at: '0099-01-02T03:04:05Z',
  };
  const body = (over: Record<string, unknown>, evaluated = '0099-12-31T23:59:59Z') => ({
    data: [{ ...item, ...over }],
    meta: { correlation_id: 'c', page: 1, page_size: 50, evaluated_at: evaluated },
  });
  const none = { type: '', status: '' } as const;
  assert.notEqual(decodeWorkbox(body({}), 1, none), null);
  assert.notEqual(decodeWorkbox(body({}, '0000-01-01T00:00:00Z'), 1, none), null);
  assert.equal(decodeWorkbox(body({ created_at: '0100-02-29T00:00:00Z' }), 1, none), null);
  assert.equal(decodeWorkbox(body({}, '1900-02-29T00:00:00Z'), 1, none), null);
});

test('renders Vietnam time with the real four-digit year and never throws', () => {
  const table: Array<[string, string]> = [
    ['2026-12-03T03:04:05Z', '10:04 03/12/2026'],
    ['2026-12-03T02:00:00.000Z', '09:00 03/12/2026'],
    ['0099-01-02T03:04:05Z', '10:04 02/01/0099'],
    ['0000-01-01T00:00:00Z', '07:00 01/01/0000'],
    ['0000-02-29T20:00:00Z', '03:00 01/03/0000'],
    ['0100-02-28T20:00:00Z', '03:00 01/03/0100'],
    ['1900-02-28T17:00:00Z', '00:00 01/03/1900'],
    ['2000-02-28T17:00:00Z', '00:00 29/02/2000'],
    ['2026-12-03T10:00:00+07:00', '10:00 03/12/2026'],
    ['2026-12-31T20:30:00-05:00', '08:30 01/01/2027'],
    ['0000-01-01T00:00:00+23:59', '07:01 31/12/-0001'],
    ['9999-12-31T23:59:59Z', '06:59 01/01/10000'],
  ];
  for (const [iso, shown] of table) assert.equal(formatDateTime(iso), shown, iso);
  for (const bad of ['2026-02-30T00:00:00Z', 'not a date', '']) {
    assert.equal(formatDateTime(bad), '—', bad);
  }
});

test('case age uses the same parser for both instants', () => {
  assert.equal(formatAge('0099-01-02T03:04:05Z', '0099-01-04T04:04:05Z'), '2 ngày 1 giờ');
  assert.equal(formatAge('2000-02-28T00:00:00Z', '2000-03-01T00:00:00Z'), '2 ngày 0 giờ');
  assert.equal(formatAge('1900-02-28T00:00:00Z', '1900-03-01T00:00:00Z'), '1 ngày 0 giờ');
  assert.equal(formatAge('2026-12-03t10:00:00z', '2026-12-03T10:30:00+00:00'), '30 phút');
  assert.equal(formatAge('2026-02-30T00:00:00Z', '2026-12-03T10:30:00Z'), '—');
});

// Review round 6: the age is the floor of the exact difference in whole minutes. Truncating each
// fraction to milliseconds first showed 59.9992 s as "1 phút".
test('case age compares fractional seconds exactly, never rounded to milliseconds', () => {
  const table: Array<[string, string, string]> = [
    ['2026-12-03T00:00:00.0009Z', '2026-12-03T00:01:00.0001Z', '0 phút'], // 59.9992 s
    ['2026-12-03T00:00:00.0001Z', '2026-12-03T00:01:00.0009Z', '1 phút'], // 60.0008 s
    ['2026-12-03T00:00:00.5Z', '2026-12-03T00:01:00.5Z', '1 phút'], // exactly 60 s
    ['2026-12-03T00:00:00.5Z', '2026-12-03T00:01:00.49999999999999999999Z', '0 phút'],
    [
      '2026-12-03T00:00:00.123456789012345678901Z',
      '2026-12-03T00:01:00.123456789012345678900Z',
      '0 phút',
    ],
    [
      '2026-12-03T00:00:00.123456789012345678901Z',
      '2026-12-03T00:01:00.123456789012345678901Z',
      '1 phút',
    ],
    ['2026-12-03T00:00:00.1000000000Z', '2026-12-03T00:01:00.1Z', '1 phút'], // trailing zeros
    ['2026-12-03T00:00:59.9999999Z', '2026-12-03T00:01:59.9999998Z', '0 phút'], // borrow
    ['2026-12-03T00:00:59.9999999Z', '2026-12-03T00:02:00Z', '1 phút'], // borrow across minute
    ['2026-12-03T00:00:00.9999Z', '2026-12-03T00:00:00.0001+00:00', '0 phút'], // negative: 0
    ['2026-12-03T00:00:00Z', '2026-12-03T00:00:00.000Z', '0 phút'], // zero age
    ['2026-12-03T07:00:00.0009+07:00', '2026-12-03T00:01:00.0001Z', '0 phút'], // offsets
    ['2026-12-03T00:00:00.0009Z', '2026-12-03T01:00:00.0001Z', '59 phút'],
    ['2026-12-03T00:00:00.0001Z', '2026-12-03T01:00:00.0001Z', '1 giờ'],
    ['2026-12-03T00:00:00.0009Z', '2026-12-04T00:00:00.0001Z', '23 giờ'],
  ];
  for (const [created, evaluated, age] of table) {
    assert.equal(formatAge(created, evaluated), age, `${created} -> ${evaluated}`);
  }
});

test('the deadline renderer ignores sub-minute fractions of any length', () => {
  assert.equal(formatDateTime('2026-12-03T02:59:59.99999999999Z'), '09:59 03/12/2026');
});

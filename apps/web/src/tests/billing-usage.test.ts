import assert from 'node:assert/strict';
import {
  currentVietnamPeriod,
  decodeBillingAdjustment,
  decodeUsageStatement,
  isValidPeriod,
  shiftPeriod,
} from '../features/billing-usage/usage-statement-api';

const PRICE_NOV = {
  id: '11111111-1111-4111-8111-111111111111',
  code: 'LIST-2026-11',
  unit_price_vnd: 1000,
  effective_from: '2026-10-31T17:00:00.000Z',
};

const PRICE_DEC = {
  id: '22222222-2222-4222-8222-222222222222',
  code: 'LIST-2026-12',
  unit_price_vnd: 1500,
  effective_from: '2026-11-30T17:00:00.000Z',
};

const VALID_CHARGE_LINE = {
  kind: 'CHARGE',
  id: '33333333-3333-4333-8333-333333333333',
  occurred_at: '2026-12-01T02:00:00.000Z',
  units: 1,
  reason_code: 'FIRST_CONCLUSIVE_AUDIT',
  waybill: 'GHN-DEC-001',
  carrier_account_id: '44444444-4444-4444-8444-444444444444',
  billable_event_id: '33333333-3333-4333-8333-333333333333',
  evidence: {
    statement_id: '55555555-5555-4555-8555-555555555555',
    statement_row_id: '66666666-6666-4666-8666-666666666666',
    line_number: 12,
    shipment_id: '77777777-7777-4777-8777-777777777777',
    billed_at: '2026-12-01T02:00:00.000Z',
  },
  price_version: PRICE_DEC,
  amount_vnd: 1500,
};

const VALID_WAIVER_LINE = {
  kind: 'WAIVER',
  id: '88888888-8888-4888-8888-888888888888',
  occurred_at: '2026-12-20T05:00:00.000Z',
  units: -1,
  reason_code: 'AUDIT_REVERSED',
  waybill: 'GHN-NOV-009',
  carrier_account_id: '44444444-4444-4444-8444-444444444444',
  billable_event_id: '99999999-9999-4999-8999-999999999999',
  evidence: {
    statement_id: '55555555-5555-4555-8555-555555555555',
    statement_row_id: '66666666-6666-4666-8666-666666666667',
    line_number: null,
    shipment_id: '77777777-7777-4777-8777-777777777778',
    billed_at: '2026-11-30T16:59:59.999Z',
  },
  price_version: PRICE_NOV,
  amount_vnd: -1000,
};

const VALID_STATEMENT = {
  period: '2026-12',
  timezone: 'Asia/Ho_Chi_Minh',
  period_start: '2026-11-30T17:00:00.000Z',
  period_end: '2026-12-31T17:00:00.000Z',
  totals: {
    charged_waybills: 1,
    waived: 1,
    reinstated: 0,
    net_units: 0,
    amount_vnd: 500,
    unpriced_lines: 0,
  },
  lines: [VALID_CHARGE_LINE, VALID_WAIVER_LINE],
};

// Period helpers follow UTC+07:00 boundaries
assert.equal(currentVietnamPeriod(new Date('2026-11-30T16:59:59.999Z')), '2026-11');
assert.equal(currentVietnamPeriod(new Date('2026-11-30T17:00:00.000Z')), '2026-12');
assert.equal(isValidPeriod('2026-12'), true);
assert.equal(isValidPeriod('1999-12'), false);
assert.equal(isValidPeriod('2026-13'), false);
assert.equal(shiftPeriod('2026-01', -1), '2025-12');
assert.equal(shiftPeriod('2026-12', 1), '2027-01');

// Valid priced statement
const decoded = decodeUsageStatement(VALID_STATEMENT);
assert.ok(decoded);
assert.equal(decoded.lines.length, 2);
assert.equal(decoded.totals.amount_vnd, 500);

// Valid unpriced statement (D18)
const unpriced = decodeUsageStatement({
  ...VALID_STATEMENT,
  totals: {
    charged_waybills: 1,
    waived: 0,
    reinstated: 0,
    net_units: 1,
    amount_vnd: null,
    unpriced_lines: 1,
  },
  lines: [{ ...VALID_CHARGE_LINE, price_version: null, amount_vnd: null }],
});
assert.ok(unpriced);
assert.equal(unpriced.totals.amount_vnd, null);
assert.equal(unpriced.totals.unpriced_lines, 1);

// Reject unpriced_lines > 0 with non-null amount_vnd (D18 fail-closed)
assert.equal(
  decodeUsageStatement({
    ...VALID_STATEMENT,
    totals: { ...VALID_STATEMENT.totals, unpriced_lines: 1, amount_vnd: 500 },
  }),
  null
);

// Reject net_units mismatch
assert.equal(
  decodeUsageStatement({
    ...VALID_STATEMENT,
    totals: { ...VALID_STATEMENT.totals, net_units: 99 },
  }),
  null
);

// Reject mismatched line amount vs units * unit_price_vnd
assert.equal(
  decodeUsageStatement({
    ...VALID_STATEMENT,
    lines: [{ ...VALID_CHARGE_LINE, amount_vnd: 999 }],
  }),
  null
);

// Reject extra key on statement
assert.equal(decodeUsageStatement({ ...VALID_STATEMENT, extra: true }), null);

// Valid WAIVER adjustment
const adj = decodeBillingAdjustment({
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  billable_event_id: '33333333-3333-4333-8333-333333333333',
  waybill: 'GHN-DEC-001',
  carrier_account_id: '44444444-4444-4444-8444-444444444444',
  kind: 'WAIVER',
  units: -1,
  reason_code: 'AUDIT_REVERSED',
  created_by: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  created_at: '2026-12-21T08:00:00.000Z',
  charge_net_units: 0,
});
assert.ok(adj);
assert.equal(adj.charge_net_units, 0);

// Reject WAIVER with charge_net_units = 1
assert.equal(
  decodeBillingAdjustment({
    ...adj,
    charge_net_units: 1,
  }),
  null
);

console.log('billing-usage decode tests passed');

// FEAT-COD-01 slice B: promoted import lines carry their source; legacy rows may name theirs.
{
  const ev = VALID_CHARGE_LINE.evidence;
  const promoted = {
    ...VALID_CHARGE_LINE,
    evidence: {
      ...ev,
      source_type: 'PROMOTED_IMPORT_LINE',
      source_import_line_id: ev.statement_row_id,
      line_number: ev.line_number ?? 1,
    },
  };
  const okPromoted = decodeUsageStatement({
    ...VALID_STATEMENT,
    lines: [promoted, VALID_WAIVER_LINE],
  });
  assert.ok(okPromoted);
  assert.equal(okPromoted.lines[0].evidence.source_type, 'PROMOTED_IMPORT_LINE');
  const legacy = { ...VALID_CHARGE_LINE, evidence: { ...ev, source_type: 'LEGACY_STATEMENT_ROW' } };
  assert.ok(decodeUsageStatement({ ...VALID_STATEMENT, lines: [legacy, VALID_WAIVER_LINE] }));
  // A promoted line must point at its own import line; an unknown source is rejected.
  const mismatched = {
    ...promoted,
    evidence: { ...promoted.evidence, source_import_line_id: 'other' },
  };
  assert.equal(
    decodeUsageStatement({ ...VALID_STATEMENT, lines: [mismatched, VALID_WAIVER_LINE] }),
    null
  );
  const unknown = { ...VALID_CHARGE_LINE, evidence: { ...ev, source_type: 'CSV' } };
  assert.equal(
    decodeUsageStatement({ ...VALID_STATEMENT, lines: [unknown, VALID_WAIVER_LINE] }),
    null
  );
  console.log('billing-usage source evidence tests passed');
}

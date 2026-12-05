import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeCodDrillDown } from '../features/cod-drill-down/cod-drill-down-api';

const SHIPMENT_ID = '11111111-1111-4111-8111-111111111111';
const STATEMENT_ID = '22222222-2222-4222-8222-222222222222';
const ROW_1_ID = '33333333-3333-4333-8333-333333333333';
const ROW_2_ID = '44444444-4444-4444-8444-444444444444';
const ACCOUNT_ID = '55555555-5555-4555-8555-555555555555';

function sampleDrillDown(overrides: Record<string, unknown> = {}) {
  return {
    summary: {
      shipment_id: SHIPMENT_ID,
      tracking_code: 'GHN123456',
      order_code: 'DH-1001',
      carrier_code: 'GHN',
      delivered_at: '2026-12-02T03:00:00.000Z',
      expected_cod_vnd: 250000,
      carrier_reported_cod_vnd: 200000,
      difference_vnd: -50000,
      statement_count: 1,
      statement_reports: [{ statement_id: STATEMENT_ID, carrier_reported_cod_vnd: 200000 }],
      state: 'SHORT',
    },
    rule: {
      rule_id: 'FEAT-COD-01/D5',
      counted_match_status: 'MATCHED_EXACT',
      counted_row_count: 1,
      excluded_row_count: 1,
    },
    source_rows: [
      {
        statement_row_id: ROW_1_ID,
        statement_id: STATEMENT_ID,
        line_number: 12,
        tracking_code: 'GHN123456',
        order_code: 'DH-1001',
        fee_type: 'COD',
        cod_collected_vnd: 200000,
        cod_paid_at: '2026-12-03',
        match_status: 'MATCHED_EXACT',
        counted: true,
        evidence: {
          carrier_account_id: ACCOUNT_ID,
          period_start: '2026-12-01',
          period_end: '2026-12-05',
          file_sha256: 'a'.repeat(64),
          statement_status: 'PROCESSED',
          imported_at: '2026-12-04T02:00:00.000Z',
        },
      },
      {
        statement_row_id: ROW_2_ID,
        statement_id: STATEMENT_ID,
        line_number: 18,
        tracking_code: 'GHN123456',
        order_code: null,
        fee_type: 'COD',
        cod_collected_vnd: 50000,
        cod_paid_at: null,
        match_status: 'MATCHED_FUZZY',
        counted: false,
        evidence: {
          carrier_account_id: ACCOUNT_ID,
          period_start: '2026-12-01',
          period_end: '2026-12-05',
          file_sha256: 'a'.repeat(64),
          statement_status: 'PROCESSED',
          imported_at: '2026-12-04T02:00:00.000Z',
        },
      },
    ],
    source_rows_truncated: false,
    ...overrides,
  };
}

describe('cod-drill-down-api', () => {
  it('decodes valid SHORT drill-down with counted exact row and excluded fuzzy row', () => {
    const decoded = decodeCodDrillDown(sampleDrillDown());
    assert.equal(decoded.summary.state, 'SHORT');
    assert.equal(decoded.summary.difference_vnd, -50000);
    assert.equal(decoded.rule.counted_row_count, 1);
    assert.equal(decoded.rule.excluded_row_count, 1);
    assert.equal(decoded.source_rows.length, 2);
    assert.equal(decoded.source_rows[0].counted, true);
    assert.equal(decoded.source_rows[1].counted, false);
  });

  it('rejects inconsistent counted flags, mismatched counts, and extra keys', () => {
    const badFlag = sampleDrillDown();
    badFlag.source_rows[1].counted = true;
    assert.throws(() => decodeCodDrillDown(badFlag));

    const badCounts = sampleDrillDown({
      rule: {
        rule_id: 'FEAT-COD-01/D5',
        counted_match_status: 'MATCHED_EXACT',
        counted_row_count: 2,
        excluded_row_count: 0,
      },
    });
    assert.throws(() => decodeCodDrillDown(badCounts));

    assert.throws(() => decodeCodDrillDown(sampleDrillDown({ raw_data: { phone: '0901234567' } })));
  });
});

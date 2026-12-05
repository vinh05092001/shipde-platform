import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeFeeDiscrepancyReport } from '../features/fee-discrepancies/fee-discrepancies-api';

const SHIPMENT_ID = '11111111-1111-4111-8111-111111111111';
const IMPORT_ID = '22222222-2222-4222-8222-222222222222';

function sampleReport(overrides: Record<string, unknown> = {}) {
  return {
    shipment_id: SHIPMENT_ID,
    carrier_code: 'GHN',
    tracking_code: 'GHN777888',
    shipment_status: 'DELIVERED',
    authoritative: false,
    vat_rule: {
      status: 'APPLIED',
      vat_rate_bps: 800,
      prices_include_vat: false,
      vat_rounding: 'HALF_UP',
    },
    lines: [
      {
        import_id: IMPORT_ID,
        import_revision: 1,
        row_number: 4,
        batch_ref: 'BATCH-2026-12',
        reported_on: '2026-12-05',
        charged_weight_g: 1000,
        expected_fee: {
          status: 'CALCULATED',
          reasons: [],
          weight_basis: 'CARRIER_CHARGED',
          chargeable_g: 1000,
        },
        components: [
          {
            component: 'FREIGHT',
            charged_vnd: 35000,
            expected_vnd: 28000,
            difference_vnd: 7000,
            outcome: 'OVERCHARGED',
            reason: null,
          },
          {
            component: 'SURCHARGE',
            charged_vnd: 0,
            expected_vnd: null,
            difference_vnd: null,
            outcome: 'UNVERIFIABLE',
            reason: 'NO_RULE',
          },
          {
            component: 'COD_FEE',
            charged_vnd: 0,
            expected_vnd: null,
            difference_vnd: null,
            outcome: 'UNVERIFIABLE',
            reason: 'NO_RULE',
          },
          {
            component: 'INSURANCE',
            charged_vnd: 0,
            expected_vnd: null,
            difference_vnd: null,
            outcome: 'UNVERIFIABLE',
            reason: 'NO_RULE',
          },
          {
            component: 'RETURN',
            charged_vnd: 0,
            expected_vnd: 0,
            difference_vnd: 0,
            outcome: 'MATCHED',
            reason: null,
          },
          {
            component: 'VAT',
            charged_vnd: 2500,
            expected_vnd: 2800,
            difference_vnd: -300,
            outcome: 'UNDERCHARGED',
            reason: null,
          },
        ],
      },
    ],
    lines_truncated: false,
    counts: { MATCHED: 1, OVERCHARGED: 1, UNDERCHARGED: 1, UNVERIFIABLE: 3 },
    suspected_overcharge_vnd: 7000,
    suspected_undercharge_vnd: 300,
    ...overrides,
  };
}

describe('fee-discrepancies-api', () => {
  it('decodes valid report with separate overcharge/undercharge totals and APPLIED VAT rule', () => {
    const decoded = decodeFeeDiscrepancyReport(sampleReport());
    assert.equal(decoded.authoritative, false);
    assert.equal(decoded.suspected_overcharge_vnd, 7000);
    assert.equal(decoded.suspected_undercharge_vnd, 300);
    assert.equal(decoded.vat_rule.status, 'APPLIED');
    assert.equal(decoded.lines[0].components.length, 6);
  });

  it('rejects authoritative=true, inconsistent difference_vnd, invalid vat_rule, and extra keys', () => {
    assert.throws(() => decodeFeeDiscrepancyReport(sampleReport({ authoritative: true })));
    assert.throws(() =>
      decodeFeeDiscrepancyReport(
        sampleReport({
          vat_rule: {
            status: 'NO_APPROVED_RATE',
            vat_rate_bps: 800,
            prices_include_vat: false,
            vat_rounding: 'HALF_UP',
          },
        })
      )
    );
    const badDiff = sampleReport();
    badDiff.lines[0].components[0].difference_vnd = 9999;
    assert.throws(() => decodeFeeDiscrepancyReport(badDiff));
    assert.throws(() => decodeFeeDiscrepancyReport(sampleReport({ extra: 1 })));
  });
});

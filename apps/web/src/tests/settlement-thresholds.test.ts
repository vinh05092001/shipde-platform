import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildSettlementThresholdInput,
  decodeSettlementThreshold,
} from '../features/settlement-thresholds/settlement-thresholds-api';

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const THRESHOLD_ID = '22222222-2222-4222-8222-222222222222';
const AUTHOR_ID = '33333333-3333-4333-8333-333333333333';
const APPROVER_ID = '44444444-4444-4444-8444-444444444444';

function sampleThreshold(overrides: Record<string, unknown> = {}) {
  return {
    id: THRESHOLD_ID,
    carrier_account_id: ACCOUNT_ID,
    version: 1,
    status: 'DRAFT',
    minimum_remittance_vnd: 500000,
    source_reference: 'Phụ lục 02 Điều 4.1 HĐ GHN-2026',
    effective_from: '2026-12-06',
    created_by: AUTHOR_ID,
    created_at: '2026-12-05T10:00:00.000Z',
    approved_by: null,
    approved_at: null,
    ...overrides,
  };
}

describe('settlement-thresholds-api', () => {
  it('validates input fields strictly and rejects fractional VND, control chars, and invalid dates', () => {
    const ok = buildSettlementThresholdInput({
      carrierAccountId: ACCOUNT_ID,
      minimumRemittanceVnd: '500000',
      sourceReference: '  HĐ GHN 2026  ',
      effectiveFrom: '2026-12-06',
    });
    assert.deepEqual(ok, {
      input: {
        carrier_account_id: ACCOUNT_ID,
        minimum_remittance_vnd: 500000,
        source_reference: 'HĐ GHN 2026',
        effective_from: '2026-12-06',
      },
    });

    assert.equal(
      'error' in
        buildSettlementThresholdInput({
          carrierAccountId: ACCOUNT_ID,
          minimumRemittanceVnd: '500000.0',
          sourceReference: 'HĐ GHN',
          effectiveFrom: '2026-12-06',
        }),
      true
    );
    assert.equal(
      'error' in
        buildSettlementThresholdInput({
          carrierAccountId: ACCOUNT_ID,
          minimumRemittanceVnd: '500000',
          sourceReference: 'bad\u0007text',
          effectiveFrom: '2026-12-06',
        }),
      true
    );
    assert.equal(
      'error' in
        buildSettlementThresholdInput({
          carrierAccountId: ACCOUNT_ID,
          minimumRemittanceVnd: '500000',
          sourceReference: 'HĐ GHN',
          effectiveFrom: '2026-02-30',
        }),
      true
    );
  });

  it('decodes DRAFT and APPROVED thresholds and rejects mismatched approval columns or unknown keys', () => {
    const draft = decodeSettlementThreshold(sampleThreshold());
    assert.equal(draft.status, 'DRAFT');

    const approved = decodeSettlementThreshold(
      sampleThreshold({
        status: 'APPROVED',
        approved_by: APPROVER_ID,
        approved_at: '2026-12-05T11:00:00.000Z',
      })
    );
    assert.equal(approved.status, 'APPROVED');

    assert.throws(() =>
      decodeSettlementThreshold(sampleThreshold({ status: 'APPROVED', approved_by: null }))
    );
    assert.throws(() =>
      decodeSettlementThreshold(sampleThreshold({ status: 'DRAFT', approved_by: APPROVER_ID }))
    );
    assert.throws(() => decodeSettlementThreshold(sampleThreshold({ extra: 1 })));
  });
});

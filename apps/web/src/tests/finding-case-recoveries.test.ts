import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeFindingCaseRecoveries,
  validateRecoveryInput,
} from '@/features/finding-case-recoveries/finding-case-recoveries-api';

const CASE_ID = '11111111-1111-4111-8111-111111111111';
const FINDING_ID = '22222222-2222-4222-8222-222222222222';
const SHIPMENT_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = '44444444-4444-4444-8444-444444444444';
const LINE_ID = '55555555-5555-4555-8555-555555555555';
const REC_ID = '66666666-6666-4666-8666-666666666666';

describe('finding-case-recoveries-api', () => {
  it('validates UUID bank_line_id and strictly positive integer VND amount', () => {
    const ok = validateRecoveryInput({ bankLineId: LINE_ID, amountText: '150000' });
    assert.equal(ok.ok, true);
    if (ok.ok) assert.equal(ok.body.amount_vnd, 150000);

    assert.equal(validateRecoveryInput({ bankLineId: 'bad', amountText: '150000' }).ok, false);
    assert.equal(validateRecoveryInput({ bankLineId: LINE_ID, amountText: '0' }).ok, false);
    assert.equal(validateRecoveryInput({ bankLineId: LINE_ID, amountText: '150.5' }).ok, false);
  });

  it('decodes FindingCaseRecoveries strictly and rejects mismatched received_vnd sums', () => {
    const valid = decodeFindingCaseRecoveries({
      case: {
        id: CASE_ID,
        finding_id: FINDING_ID,
        status: 'PARTIALLY_RECOVERED',
        suspected_vnd: 300000,
        verified_vnd: 300000,
        accepted_vnd: 300000,
        received_vnd: 150000,
        opened_by: USER_ID,
        opened_at: '2026-12-04T01:00:00.000Z',
        finding: {
          type: 'D5_COD_MISMATCH',
          status: 'CONFIRMED',
          tracking_code: 'GHN123456',
          shipment_id: SHIPMENT_ID,
        },
      },
      recoveries: [
        {
          id: REC_ID,
          bank_line_id: LINE_ID,
          amount_vnd: 150000,
          received_at: '2026-12-05T08:00:00.000Z',
          recorded_by: USER_ID,
          recorded_at: '2026-12-06T01:55:00.000Z',
        },
      ],
    });
    assert.equal(valid.case.received_vnd, 150000);

    assert.throws(() =>
      decodeFindingCaseRecoveries({
        case: { ...valid.case, received_vnd: 200000 },
        recoveries: valid.recoveries,
      })
    );
  });
});

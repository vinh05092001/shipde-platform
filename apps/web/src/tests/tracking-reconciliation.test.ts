import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeTrackingReconciliation,
  validateMerchantIdInput,
} from '@/features/tracking-reconciliation/tracking-reconciliation-api';

const MERCHANT_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';

describe('tracking-reconciliation-api', () => {
  it('validates merchant_id UUID format before firing body-free reconciliation POST', () => {
    assert.equal(validateMerchantIdInput(MERCHANT_ID), null);
    assert.equal(
      validateMerchantIdInput('not-a-uuid'),
      'Mã cửa hàng không hợp lệ. Hãy sao chép đúng mã từ danh sách cửa hàng.'
    );
  });

  it('decodes TrackingReconciliationResult strictly and rejects unknown outcome keys or negative counts', () => {
    const res = decodeTrackingReconciliation({
      merchant_id: MERCHANT_ID,
      run_id: RUN_ID,
      expedited: 5,
      seeded: 2,
      claimed: 7,
      stored: 14,
      unmapped: 1,
      lost: 0,
      outcomes: { SUCCEEDED: 6, FINAL: 1 },
    });
    assert.equal(res.stored, 14);
    assert.equal(res.outcomes.SUCCEEDED, 6);

    assert.throws(() =>
      decodeTrackingReconciliation({
        ...res,
        outcomes: { SUCCEEDED: 6, BOGUS: 1 },
      })
    );
    assert.throws(() =>
      decodeTrackingReconciliation({
        ...res,
        unmapped: -1,
      })
    );
  });
});

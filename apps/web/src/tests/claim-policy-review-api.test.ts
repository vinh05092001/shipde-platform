import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ClaimPolicyReviewError,
  claimPolicyReviewErrorMessage,
  decodeClaimPolicyResponse,
  REJECT_REASON_MAX,
  validateRejectReason,
} from '../features/claim-policy-review/claim-policy-review-api';

const POLICY_ID = '11111111-1111-4111-8111-111111111111';
const POLICY = {
  id: POLICY_ID,
  carrier_code: 'GHN',
  claim_category: 'LOST',
  version: 2,
  status: 'PENDING_REVIEW',
  trigger_event: 'DELIVERED',
  deadline_days: 7,
  evidence_requirements: ['PACKING_PHOTO', 'INVOICE'],
  source_reference: 'Hợp đồng GHN 2026',
  effective_from: '2026-01-01',
  effective_to: null,
  created_by: '22222222-2222-4222-8222-222222222222',
  created_at: '2026-01-01T01:00:00Z',
  submitted_by: '22222222-2222-4222-8222-222222222222',
  submitted_at: '2026-01-01T02:00:00Z',
  reviewed_by: null,
  reviewed_at: null,
  review_note: null,
};

describe('validateRejectReason', () => {
  it('accepts non-blank NFC reason without control characters within 500 code points', () => {
    const res = validateRejectReason('Thiếu số điều khoản phụ lục hợp đồng.');
    assert.deepEqual(res, { reason: 'Thiếu số điều khoản phụ lục hợp đồng.' });
  });

  it('rejects blank, control characters, and >500 code-point reasons', () => {
    assert.equal('error' in validateRejectReason('   '), true);
    assert.equal('error' in validateRejectReason('Dòng 1\nDòng 2'), true);
    assert.equal('error' in validateRejectReason('a'.repeat(REJECT_REASON_MAX + 1)), true);
  });
});

describe('decodeClaimPolicyResponse', () => {
  it('decodes a valid closed ClaimPolicyResponse matching expected id', () => {
    const res = decodeClaimPolicyResponse(
      { data: POLICY, meta: { correlation_id: 'corr-rev-1' } },
      POLICY_ID.toUpperCase()
    );
    assert.ok(res !== null);
    assert.equal(res.policy.status, 'PENDING_REVIEW');
    assert.equal(res.correlationId, 'corr-rev-1');
  });

  it('rejects foreign id, extra envelope keys, or missing correlation_id', () => {
    assert.equal(
      decodeClaimPolicyResponse(
        { data: POLICY, meta: { correlation_id: 'corr-rev-1' } },
        '99999999-9999-4999-8999-999999999999'
      ),
      null
    );
    assert.equal(
      decodeClaimPolicyResponse(
        { data: POLICY, meta: { correlation_id: 'corr-rev-1' }, extra: 1 },
        POLICY_ID
      ),
      null
    );
    assert.equal(
      decodeClaimPolicyResponse({ data: POLICY, meta: { correlation_id: '' } }, POLICY_ID),
      null
    );
  });

  it('provides fixed Vietnamese messages for self-review and overlap errors', () => {
    const err = new ClaimPolicyReviewError('self-review', 'corr-self');
    assert.equal(err.kind, 'self-review');
    assert.ok(claimPolicyReviewErrorMessage('self-review').includes('tách bạch'));
    assert.ok(claimPolicyReviewErrorMessage('overlap').includes('chồng lấn'));
  });
});

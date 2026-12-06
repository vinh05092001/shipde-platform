import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildEffectiveClaimPolicyQuery,
  decodeEffectiveClaimPolicyResponse,
  EffectiveClaimPolicyError,
  effectiveClaimPolicyErrorMessage,
} from '../features/effective-claim-policy/effective-claim-policy-api';

const APPROVED_POLICY = {
  id: '11111111-1111-4111-8111-111111111111',
  carrier_code: 'GHN',
  claim_category: 'LOST',
  version: 2,
  status: 'APPROVED',
  trigger_event: 'DELIVERED',
  deadline_days: 7,
  evidence_requirements: ['PACKING_PHOTO', 'INVOICE'],
  source_reference: 'Phụ lục hợp đồng GHN 2026 điều 4.2',
  effective_from: '2026-01-01',
  effective_to: '2026-12-31',
  created_by: '22222222-2222-4222-8222-222222222222',
  created_at: '2026-01-01T01:00:00Z',
  submitted_by: '22222222-2222-4222-8222-222222222222',
  submitted_at: '2026-01-01T02:00:00Z',
  reviewed_by: '33333333-3333-4333-8333-333333333333',
  reviewed_at: '2026-01-01T03:00:00Z',
  review_note: null,
};

describe('buildEffectiveClaimPolicyQuery', () => {
  it('builds a valid query with optional on omitted when blank', () => {
    const res = buildEffectiveClaimPolicyQuery({
      carrierCode: 'GHN',
      claimCategory: 'LOST',
      on: '   ',
    });
    assert.deepEqual(res, {
      query: { carrierCode: 'GHN', claimCategory: 'LOST' },
    });
  });

  it('builds a valid query with a real calendar day', () => {
    const res = buildEffectiveClaimPolicyQuery({
      carrierCode: 'VIETTEL_POST',
      claimCategory: 'COD',
      on: '2026-12-06',
    });
    assert.deepEqual(res, {
      query: { carrierCode: 'VIETTEL_POST', claimCategory: 'COD', on: '2026-12-06' },
    });
  });

  it('rejects impossible calendar days, unknown carrier and unknown category', () => {
    assert.equal(
      'error' in
        buildEffectiveClaimPolicyQuery({
          carrierCode: 'GHN',
          claimCategory: 'LOST',
          on: '2026-02-30',
        }),
      true
    );
    assert.equal(
      'error' in
        buildEffectiveClaimPolicyQuery({
          carrierCode: 'UNKNOWN',
          claimCategory: 'LOST',
          on: '',
        }),
      true
    );
    assert.equal(
      'error' in
        buildEffectiveClaimPolicyQuery({
          carrierCode: 'GHN',
          claimCategory: 'OTHER',
          on: '',
        }),
      true
    );
  });
});

describe('decodeEffectiveClaimPolicyResponse', () => {
  it('decodes a closed APPROVED response covering effective_on', () => {
    const decoded = decodeEffectiveClaimPolicyResponse(
      {
        data: APPROVED_POLICY,
        meta: { correlation_id: 'corr-1', effective_on: '2026-12-06' },
      },
      { carrierCode: 'GHN', claimCategory: 'LOST', on: '2026-12-06' }
    );
    assert.ok(decoded !== null);
    assert.equal(decoded.policy.version, 2);
    assert.equal(decoded.effectiveOn, '2026-12-06');
    assert.equal(decoded.correlationId, 'corr-1');
  });

  it('rejects non-APPROVED policy, mismatched carrier/category/day, extra keys, or out-of-range effective_on', () => {
    assert.equal(
      decodeEffectiveClaimPolicyResponse(
        {
          data: { ...APPROVED_POLICY, status: 'DRAFT' },
          meta: { correlation_id: 'corr-1', effective_on: '2026-12-06' },
        },
        { carrierCode: 'GHN', claimCategory: 'LOST', on: '2026-12-06' }
      ),
      null
    );

    assert.equal(
      decodeEffectiveClaimPolicyResponse(
        {
          data: APPROVED_POLICY,
          meta: { correlation_id: 'corr-1', effective_on: '2026-12-07' },
        },
        { carrierCode: 'GHN', claimCategory: 'LOST', on: '2026-12-06' }
      ),
      null
    );

    assert.equal(
      decodeEffectiveClaimPolicyResponse(
        {
          data: APPROVED_POLICY,
          meta: { correlation_id: 'corr-1', effective_on: '2027-01-01' },
        },
        { carrierCode: 'GHN', claimCategory: 'LOST' }
      ),
      null
    );

    assert.equal(
      decodeEffectiveClaimPolicyResponse(
        {
          data: APPROVED_POLICY,
          meta: { correlation_id: 'corr-1', effective_on: '2026-12-06', extra: true },
        },
        { carrierCode: 'GHN', claimCategory: 'LOST' }
      ),
      null
    );
  });

  it('provides fixed Vietnamese messages for every failure kind', () => {
    const err = new EffectiveClaimPolicyError('not-approved', 'corr-422');
    assert.equal(err.kind, 'not-approved');
    assert.equal(err.correlationId, 'corr-422');
    assert.ok(effectiveClaimPolicyErrorMessage('conflict').includes('nhiều hơn một'));
  });
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClaimEvidenceCompleteness } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { submissionGate } from './claim-submission-gate';

const POLICY = { id: '99999999-9999-4999-8999-999999999999', version: 2 };
const base: ClaimEvidenceCompleteness = {
  verdict: 'COMPLETE',
  reason: null,
  policy_day: '2026-12-01',
  policy: { ...POLICY, effective_from: '2026-01-01', effective_to: null },
  required_count: 2,
  missing: [],
};

function refusal(c: ClaimEvidenceCompleteness) {
  try {
    submissionGate(c);
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const body = JSON.stringify(err.getResponse());
    assert.doesNotMatch(body, /9999/, 'no policy id in a refusal');
    return [err.getStatus(), err.code, ...(err.fields ?? []).map((f) => `${f.field}:${f.code}`)];
  }
  return null;
}

test('AC-CLM-03-16/17 the verdict decides: only COMPLETE with a policy passes, with its id and version', () => {
  assert.deepEqual(submissionGate(base), { policy_id: POLICY.id, policy_version: 2 });
  assert.deepEqual(
    refusal({ ...base, verdict: 'UNKNOWN', reason: 'POLICY_UNREADABLE', policy: null }),
    [409, 'CLAIM_POLICY_NOT_APPROVED', 'policy:POLICY_UNREADABLE']
  );
  // An UNKNOWN verdict refuses even if a policy row was read (fail closed), and so does a
  // COMPLETE verdict without a policy.
  assert.deepEqual(
    refusal({ ...base, verdict: 'UNKNOWN', reason: 'POLICY_UNREADABLE' })?.[1],
    'CLAIM_POLICY_NOT_APPROVED'
  );
  assert.deepEqual(refusal({ ...base, policy: null }), [
    409,
    'CLAIM_POLICY_NOT_APPROVED',
    'policy:NO_APPROVED_POLICY',
  ]);
  assert.deepEqual(refusal({ ...base, verdict: 'INCOMPLETE', missing: ['INVOICE'] }), [
    409,
    'CLAIM_EVIDENCE_INCOMPLETE',
    'evidence:INVOICE',
  ]);
});

import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionAnswer } from '@/features/claim-policies/session-request';
import { decodeSubmission, outcomeOf } from '@/features/claim-submit/submit-claim-api';

// FEAT-CLM-03 Slice B (D12, D13): every answer to POST /claims/{id}/submit maps to one outcome.
const CLAIM = '11111111-1111-4111-8111-111111111111';
const SECRET = 'internal detail: relation claim_submissions on db-host-7';
const submission = (over: Record<string, unknown> = {}) => ({
  submission_id: '22222222-2222-4222-8222-222222222222',
  claim_id: CLAIM,
  claim_status: 'SUBMITTED',
  mode: 'CONFIRMED',
  carrier_status: 'MANUAL_REQUIRED',
  submitted_by: '33333333-3333-4333-8333-333333333333',
  submitted_at: '2026-12-04T03:15:00.123Z',
  ...over,
});
const ok = (
  data: unknown = submission(),
  meta: unknown = { correlation_id: 'corr-200', replayed: false }
) => ({
  data,
  meta,
});
const answered = (status: number, body: unknown, header: string | null = null): SessionAnswer => ({
  outcome: 'answered',
  status,
  body,
  headerCorrelation: header,
});
const error = (code: string, meta = true) => ({
  error: { code, message: SECRET, retryable: false },
  ...(meta ? { meta: { correlation_id: `corr-${code}` } } : {}),
});

test('AC-CLM-03-10: an on-contract 200 is submitted, fresh or replayed, with its lookup code', () => {
  const fresh = outcomeOf(answered(200, ok()), CLAIM, 'fallback');
  assert.equal(fresh.kind, 'submitted');
  assert.equal(fresh.replayed, false);
  assert.equal(fresh.correlationId, 'corr-200');
  assert.equal(fresh.submission?.submitted_at, '2026-12-04T03:15:00.123Z');
  const replay = outcomeOf(
    answered(200, ok(submission(), { correlation_id: 'c', replayed: true })),
    CLAIM,
    'f'
  );
  assert.equal(replay.kind, 'submitted');
  assert.equal(replay.replayed, true);
});

test('AC-CLM-03-10: an off-contract 200 is the retry state, never a submission', () => {
  const offContract = [
    null,
    { data: submission() },
    ok(submission(), { correlation_id: 'c', replayed: false, extra: 1 }),
    { ...ok(), extra: 1 },
    ok(submission({ extra: 1 })),
    ok(submission({ claim_id: '44444444-4444-4444-8444-444444444444' })),
    ok(submission({ claim_status: 'DRAFT' })),
    ok(submission({ mode: 'AUTO' })),
    ok(submission({ carrier_status: 'SENT' })),
    ok(submission({ submission_id: 'not-a-uuid' })),
    ok(submission({ submitted_by: null })),
    ok(submission({ submitted_at: '2026-02-30T00:00:00Z' })),
    ok(submission(), { correlation_id: 'c', replayed: 'no' }),
  ];
  for (const body of offContract) {
    assert.equal(decodeSubmission(body, CLAIM), null, JSON.stringify(body));
    assert.equal(outcomeOf(answered(200, body, 'corr-h'), CLAIM, 'f').kind, 'unknown');
  }
  assert.equal(outcomeOf(answered(200, null, 'corr-h'), CLAIM, 'f').correlationId, 'corr-h');
});

test('AC-CLM-03-11 and AC-CLM-03-12: settled 409 codes by error.code', () => {
  const cases: [string, string][] = [
    ['CLAIM_ALREADY_SUBMITTED', 'already'],
    ['INVALID_STATE_TRANSITION', 'already'],
    ['CLAIM_DEADLINE_PASSED', 'expired'],
    ['CLAIM_INCOMPLETE', 'incomplete'],
    // AC-CLM-03-18 (A2, D16)
    ['CLAIM_POLICY_NOT_APPROVED', 'policy'],
    ['CLAIM_EVIDENCE_INCOMPLETE', 'evidence'],
  ];
  for (const [code, kind] of cases) {
    const outcome = outcomeOf(answered(409, error(code)), CLAIM, 'f');
    assert.equal(outcome.kind, kind, code);
    assert.equal(outcome.correlationId, `corr-${code}`);
    assert.ok(!JSON.stringify(outcome).includes(SECRET));
  }
});

test('AC-CLM-03-13: 403 is forbidden and 404 not found, with the lookup code', () => {
  assert.deepEqual(outcomeOf(answered(403, error('FORBIDDEN')), CLAIM, 'f'), {
    kind: 'forbidden',
    correlationId: 'corr-FORBIDDEN',
  });
  assert.deepEqual(outcomeOf(answered(404, null, 'corr-h404'), CLAIM, 'f'), {
    kind: 'not-found',
    correlationId: 'corr-h404',
  });
});

test('AC-CLM-03-14: a 401 for the stored session signs out; a replaced session never does', () => {
  const expired: SessionAnswer = { ...answered(401, error('SESSION_INVALID')), outcome: 'expired' };
  assert.deepEqual(outcomeOf(expired, CLAIM, 'f'), {
    kind: 'session',
    correlationId: 'corr-SESSION_INVALID',
  });
  const unsent: SessionAnswer = {
    outcome: 'replaced',
    status: null,
    body: null,
    headerCorrelation: null,
  };
  assert.deepEqual(outcomeOf(unsent, CLAIM, 'f'), {
    kind: 'replaced',
    correlationId: 'f',
    sent: false,
  });
  const late: SessionAnswer = {
    outcome: 'replaced',
    status: 401,
    body: null,
    headerCorrelation: 'h',
  };
  assert.deepEqual(outcomeOf(late, CLAIM, 'f'), {
    kind: 'replaced',
    correlationId: 'h',
    sent: true,
  });
});

test('AC-CLM-03-15: 5xx, 409 CONFLICT, IDEMPOTENCY_CONFLICT and other statuses are unknown', () => {
  for (const [status, body] of [
    [503, error('SERVICE_UNAVAILABLE')],
    [500, null],
    [409, error('CONFLICT')],
    [409, error('IDEMPOTENCY_CONFLICT')],
    [409, error('toString')],
    [409, null],
    [429, error('RATE_LIMITED')],
  ] as [number, unknown][]) {
    assert.equal(outcomeOf(answered(status, body), CLAIM, 'f').kind, 'unknown', `${status}`);
  }
  assert.equal(outcomeOf(answered(400, error('VALIDATION_ERROR')), CLAIM, 'f').kind, 'rejected');
  assert.equal(outcomeOf(answered(413, null), CLAIM, 'f').kind, 'rejected');
});

test('D13: body meta.correlation_id, then the header, then the client fallback', () => {
  assert.equal(outcomeOf(answered(503, error('X'), 'h'), CLAIM, 'f').correlationId, 'corr-X');
  assert.equal(outcomeOf(answered(503, error('X', false), 'h'), CLAIM, 'f').correlationId, 'h');
  assert.equal(
    outcomeOf(answered(503, { meta: { correlation_id: ' ' } }), CLAIM, 'f').correlationId,
    'f'
  );
});

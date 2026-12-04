import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RateVersion } from '@shipde/contracts';
import type { SessionAnswer } from '@/features/claim-policies/session-request';
import { reasonProblem } from '@/features/settlement-policies/review-rules';
import { outcomeOf, versionActions } from '@/features/rate-versions/review-outcome';
import { stored } from './rate-versions-fixture';

// FEAT-RATE-03 Slice B1 (D11): actions and the self-review lock, the reject reason and the fixed
// outcome per answer.
const AUTHOR = 'abcdef01-abcd-4abc-8abc-abcdefabcdef';
const SUBMITTER = 'fedcba98-fedc-4fed-8fed-fedcbafedcba';
const REVIEWER = '33333333-3333-4333-8333-333333333333';
const pending = { ...stored, created_by: AUTHOR, submitted_by: SUBMITTER } as RateVersion;
const draft = {
  ...pending,
  status: 'DRAFT',
  submitted_by: null,
  submitted_at: null,
} as RateVersion;
const all = { author: true, approve: true };

test('AC-RATE-03-08: submit for an author on a draft; review only for a different approver', () => {
  assert.deepEqual(versionActions(draft, all, AUTHOR), {
    submit: true,
    review: false,
    selfNote: null,
  });
  assert.equal(versionActions(draft, { author: false, approve: true }, AUTHOR).submit, false);
  assert.deepEqual(versionActions(pending, all, REVIEWER), {
    submit: false,
    review: true,
    selfNote: null,
  });
  assert.equal(versionActions(pending, { author: true, approve: false }, REVIEWER).review, false);
  for (const self of [AUTHOR, SUBMITTER, AUTHOR.toUpperCase(), SUBMITTER.toUpperCase()]) {
    const own = versionActions(pending, all, self);
    assert.equal(own.review, false, self);
    assert.match(own.selfNote ?? '', /không thể tự duyệt/);
  }
  for (const status of ['APPROVED', 'REJECTED'] as const)
    assert.deepEqual(versionActions({ ...pending, status }, all, REVIEWER), {
      submit: false,
      review: false,
      selfNote: null,
    });
});

test('AC-RATE-03-09: reject reason follows D6 before any request', () => {
  assert.equal(reasonProblem('Sai mã dịch vụ'), null);
  assert.equal(reasonProblem('é'.repeat(500)), null);
  assert.notEqual(reasonProblem(' \t '), null);
  assert.notEqual(reasonProblem('a\nb'), null);
  assert.notEqual(reasonProblem('x'.repeat(501)), null);
});

const SECRET = 'internal detail on db-host-7';
const answered = (status: number, body: unknown): SessionAnswer => ({
  outcome: 'answered',
  status,
  body,
  headerCorrelation: 'corr-header',
});
const failure = (status: number, code: string) =>
  answered(status, {
    error: { code, message: SECRET, retryable: false },
    meta: { correlation_id: `corr-${status}` },
  });

test('AC-RATE-03-09: each answer has its fixed text, correlation and reload decision', () => {
  const ok = answered(200, { data: stored, meta: { correlation_id: 'corr-ok' } });
  const cases: [SessionAnswer | null, string, boolean, string][] = [
    [ok, 'done', false, 'corr-ok'],
    [failure(403, 'SELF_REVIEW_FORBIDDEN'), 'self', false, 'corr-403'],
    [failure(403, 'FORBIDDEN'), 'forbidden', false, 'corr-403'],
    [failure(409, 'SERVICE_NOT_IN_CATALOG'), 'catalog', true, 'corr-409'],
    [failure(409, 'RATE_EXAMPLES_FAILED'), 'examples', true, 'corr-409'],
    [failure(409, 'INVALID_STATE_TRANSITION'), 'stale', true, 'corr-409'],
    [failure(409, 'CONFLICT'), 'stale', true, 'corr-409'],
    [failure(409, 'constructor'), 'stale', true, 'corr-409'],
    [failure(404, 'NOT_FOUND'), 'gone', true, 'corr-404'],
    [failure(400, 'VALIDATION_ERROR'), 'invalid', false, 'corr-400'],
    [failure(503, 'SERVICE_UNAVAILABLE'), 'unknown', true, 'corr-503'],
    [answered(200, { data: { id: 'x' }, meta: {} }), 'unknown', true, 'corr-header'],
    [null, 'unknown', true, 'client-id'],
    [{ ...failure(401, 'SESSION_INVALID'), outcome: 'expired' }, 'session', false, 'corr-401'],
  ];
  for (const [answer, kind, reload, correlation] of cases) {
    const outcome = outcomeOf(answer, 'client-id');
    assert.equal(outcome.kind, kind, kind);
    assert.equal(outcome.reload, reload, kind);
    assert.equal(outcome.correlationId, correlation, kind);
    assert.doesNotMatch(outcome.message, /db-host/);
    assert.equal(outcome.version !== null, kind === 'done', kind);
  }
  const replaced = outcomeOf(
    { outcome: 'replaced', status: null, body: null, headerCorrelation: null },
    'client-id'
  );
  assert.equal(replaced.kind, 'replaced');
  assert.equal(replaced.reload, false);
});

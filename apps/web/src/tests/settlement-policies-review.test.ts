import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SettlementPolicy } from '@shipde/contracts';
import type { SessionAnswer } from '@/features/claim-policies/session-request';
import { actionsFor, outcomeOf, reasonProblem } from '@/features/settlement-policies/review-rules';

// FEAT-SET-01 Slice B1 (D16): which review actions a row offers, the reject reason rules and the
// fixed outcome per answer.
const AUTHOR = '11111111-1111-4111-8111-111111111111';
const SUBMITTER = '22222222-2222-4222-8222-222222222222';
const REVIEWER = '33333333-3333-4333-8333-333333333333';
const base = {
  status: 'DRAFT',
  created_by: AUTHOR,
  submitted_by: null,
} as unknown as SettlementPolicy;
const pending = { ...base, status: 'PENDING_REVIEW', submitted_by: SUBMITTER } as SettlementPolicy;
const all = { author: true, approve: true };
const none = { author: false, approve: false };

test('AC-SET-01-18: submit for an author on a draft; review only for a different approver', () => {
  assert.deepEqual(actionsFor(base, all, REVIEWER), {
    submit: true,
    review: false,
    selfNote: null,
  });
  assert.equal(actionsFor(base, { author: false, approve: true }, AUTHOR).submit, false);
  assert.deepEqual(actionsFor(pending, all, REVIEWER), {
    submit: false,
    review: true,
    selfNote: null,
  });
  assert.equal(actionsFor(pending, none, REVIEWER).review, false);
  assert.equal(actionsFor(pending, { author: true, approve: false }, REVIEWER).review, false);
  for (const self of [AUTHOR, SUBMITTER]) {
    const own = actionsFor(pending, all, self);
    assert.equal(own.review, false);
    assert.match(own.selfNote ?? '', /không thể tự duyệt/);
  }
  for (const status of ['APPROVED', 'REJECTED'] as const) {
    const done = actionsFor({ ...pending, status }, all, REVIEWER);
    assert.deepEqual(done, { submit: false, review: false, selfNote: null });
  }
});

test('AC-SET-01-19: reject reason follows D12 before any request', () => {
  assert.equal(reasonProblem('Sai phụ lục'), null);
  assert.equal(reasonProblem('  Sai phụ lục  '), null, 'kept untrimmed, not blank');
  assert.equal(reasonProblem('x'.repeat(500)), null);
  assert.equal(reasonProblem('é'.repeat(500)), null, 'counted after NFC');
  assert.match(reasonProblem('') ?? '', /Hãy nhập/);
  assert.match(reasonProblem('   ') ?? '', /Hãy nhập/);
  assert.match(reasonProblem('a\nb') ?? '', /điều khiển/);
  assert.match(reasonProblem('a\u0007b') ?? '', /điều khiển/);
  assert.match(reasonProblem('x'.repeat(501)) ?? '', /500/);
});

const answered = (status: number, body: unknown): SessionAnswer => ({
  outcome: 'answered',
  status,
  body,
  headerCorrelation: 'corr-header',
});
const failure = (status: number, code: string) =>
  answered(status, {
    error: { code, message: 'internal detail on db-host-7', retryable: false },
    meta: { correlation_id: `corr-${status}` },
  });

const stored = {
  id: '00000000-0000-4000-8000-000000000001',
  carrier_account_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  version: 1,
  status: 'PENDING_REVIEW',
  eligibility_days_after_delivery: 0,
  batch_weekdays: [2],
  batch_cutoff_time: '09:30',
  transfer_lag_business_days: 0,
  holidays: [],
  source_reference: 'Phụ lục 2',
  effective_from: '2026-12-01',
  effective_to: null,
  created_by: AUTHOR,
  created_at: '2026-12-02T03:00:00Z',
  submitted_by: SUBMITTER,
  submitted_at: '2026-12-02T04:00:00Z',
  reviewed_by: null,
  reviewed_at: null,
  review_note: null,
};

test('AC-SET-01-19: each answer has its fixed text, correlation and reload decision', () => {
  const cases: [SessionAnswer | null, string, boolean, string][] = [
    [answered(200, { data: stored, meta: { correlation_id: 'corr-ok' } }), 'done', true, 'corr-ok'],
    [failure(403, 'SELF_REVIEW_FORBIDDEN'), 'self', false, 'corr-403'],
    [failure(403, 'FORBIDDEN'), 'forbidden', false, 'corr-403'],
    [failure(409, 'EFFECTIVE_RANGE_OVERLAP'), 'overlap', true, 'corr-409'],
    [failure(409, 'INVALID_STATE_TRANSITION'), 'stale', true, 'corr-409'],
    [failure(404, 'NOT_FOUND'), 'gone', true, 'corr-404'],
    [failure(400, 'VALIDATION_ERROR'), 'invalid', false, 'corr-400'],
    [failure(503, 'SERVICE_UNAVAILABLE'), 'unknown', true, 'corr-503'],
    [answered(200, { data: { id: 'x' }, meta: {} }), 'unknown', true, 'corr-header'],
    [null, 'unknown', true, 'client-id'],
    [{ ...failure(401, 'SESSION_INVALID'), outcome: 'expired' }, 'session', false, 'corr-401'],
    [
      { outcome: 'replaced', status: null, body: null, headerCorrelation: null },
      'replaced',
      false,
      '',
    ],
  ];
  for (const [answer, kind, reload, correlation] of cases) {
    const outcome = outcomeOf(answer, 'client-id');
    assert.equal(outcome.kind, kind, kind);
    assert.equal(outcome.reload, reload, kind);
    if (correlation) assert.equal(outcome.correlationId, correlation, kind);
    assert.doesNotMatch(outcome.message, /db-host/);
  }
});

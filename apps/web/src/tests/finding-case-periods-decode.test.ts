import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodePeriods, periodsOutcomeOf } from '@/features/finding-cases/case-periods-api';
import type { SessionAnswer } from '@/features/claim-policies/session-request';
import { errorBody } from './finding-case-fixtures';
import { SHOWN, periodsBody, refusalBody } from './finding-case-periods-fixtures';

// FEAT-CAS-04 Slice B (D12, D13): decoding the periods answers.
const answer = (status: number, body: unknown): SessionAnswer => ({
  outcome: 'answered',
  status,
  body,
  headerCorrelation: null,
});
const kindOf = (status: number, body: unknown) =>
  periodsOutcomeOf(answer(status, body), SHOWN, 'fallback').kind;

test('AC-CAS-04-07: the exact contract body for the shown case decodes, oldest first', () => {
  const decoded = decodePeriods(periodsBody(['2026-12', '2027-01']), SHOWN);
  assert.deepEqual(
    decoded?.periods.map((p) => p.period),
    ['2026-12', '2027-01']
  );
  assert.equal(decoded?.origin_period, '2026-11');
});

test('D12: another case, an extra key, a bad month or an unordered list is off-contract', () => {
  const other = { case_id: '55555555-5555-4555-8555-555555555555' };
  assert.equal(decodePeriods(periodsBody([], other), SHOWN), null);
  assert.equal(decodePeriods(periodsBody([], { extra: 1 }), SHOWN), null);
  assert.equal(decodePeriods(periodsBody(['2026-13']), SHOWN), null);
  assert.equal(decodePeriods(periodsBody(['2027-01', '2026-12']), SHOWN), null);
  assert.equal(decodePeriods(periodsBody(['2026-11']), SHOWN), null);
  assert.equal(kindOf(200, periodsBody([], { origin_period: '26-11' })), 'unknown');
});

test('AC-CAS-04-08: 201 is a new carry, 200 an existing one', () => {
  const created = periodsOutcomeOf(answer(201, periodsBody(['2026-12'])), SHOWN, 'f');
  assert.equal(created.kind, 'periods');
  assert.equal(created.created, true);
  assert.equal(periodsOutcomeOf(answer(200, periodsBody(['2026-12'])), SHOWN, 'f').created, false);
});

test('AC-CAS-04-09: a 400 reads only the period field code, never a message', () => {
  for (const code of ['NOT_AFTER_ORIGIN', 'TOO_FAR_AHEAD', 'INVALID_FORMAT']) {
    const outcome = periodsOutcomeOf(answer(400, refusalBody(code)), SHOWN, 'f');
    assert.deepEqual(outcome, { kind: 'rejected', correlationId: `corr-${code}`, refusal: code });
    assert.ok(!JSON.stringify(outcome).includes('internal detail'));
  }
  const other = periodsOutcomeOf(answer(400, errorBody('VALIDATION_ERROR')), SHOWN, 'f');
  assert.equal(other.refusal, null);
});

test('AC-CAS-04-10/11: 403, 404, 409 and 5xx each map to their outcome', () => {
  assert.equal(kindOf(403, errorBody('FORBIDDEN')), 'forbidden');
  assert.equal(kindOf(404, errorBody('RESOURCE_NOT_FOUND')), 'not-found');
  assert.equal(kindOf(409, errorBody('CONFLICT')), 'conflict');
  assert.equal(kindOf(503, errorBody('UNAVAILABLE')), 'unknown');
});

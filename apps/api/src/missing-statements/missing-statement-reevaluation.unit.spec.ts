import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MissingStatementInput } from './missing-statement-classifier';
import {
  decideReevaluation,
  type EvaluationEntry,
  type ReevaluationDecision,
} from './missing-statement-reevaluation';
import { predictMilestones, type SettlementTerms } from './settlement-milestones';

const POLICY_1 = '7b0d8a3e-2f4c-4c1e-9a55-0d6b2e1f3a10';
const POLICY_2 = '0c4e7f21-9d3a-4b6e-8f10-2a5c7e9b1d34';
const TERMS: SettlementTerms = Object.freeze({
  policy_version_id: POLICY_1,
  eligibility_days_after_delivery: 2,
  batch_weekdays: Object.freeze([2, 5]),
  batch_cutoff_time: '17:00',
  transfer_lag_business_days: 3,
  holidays: Object.freeze([]),
});
const DELIVERED = new Date('2026-12-01T10:00:00+07:00');
const p = predictMilestones(DELIVERED, TERMS);
assert.ok(p.ok);
const M = p.milestones;
const at = (iso: string, deltaMs = 0) => new Date(Date.parse(iso) + deltaMs);

function input(patch: Partial<MissingStatementInput>): MissingStatementInput {
  return {
    now: at(M.a, -1),
    delivered_at: DELIVERED,
    terms: TERMS,
    has_statement_line: false,
    valid_exclusion: false,
    ...patch,
  };
}

function appended(decision: ReevaluationDecision): EvaluationEntry {
  assert.equal(decision.kind, 'APPEND');
  assert.ok(Object.isFrozen(decision.entry) && Object.isFrozen(decision.entry.causes));
  return decision.entry;
}

/** Applies a run of evaluations the way the store does: append on APPEND, keep otherwise. */
function run(steps: MissingStatementInput[]): EvaluationEntry[] {
  const history: EvaluationEntry[] = [];
  for (const step of steps) {
    const decision = decideReevaluation(history.at(-1) ?? null, step);
    if (decision.kind === 'APPEND') history.push(decision.entry);
  }
  return history;
}

test('AC-MIS-02-01 the clock alone appends one TIME entry per state change and nothing in between', () => {
  const history = run([
    input({ now: at(M.a, -1) }),
    input({ now: at(M.a, -1) }),
    input({ now: at(M.a) }),
    input({ now: at(M.b, -1) }),
    input({ now: at(M.b) }),
    input({ now: at(M.c) }),
    input({ now: at(M.c, 86_400_000) }),
  ]);
  assert.deepEqual(
    history.map((e) => [e.sequence, e.outcome, e.causes.join('+')]),
    [
      [1, 'NOT_ELIGIBLE', 'INITIAL'],
      [2, 'ELIGIBLE_WAITING_BATCH', 'TIME'],
      [3, 'BATCH_CLOSED_WAITING_TRANSFER', 'TIME'],
      [4, 'OVERDUE_MISSING_COD_SUSPECTED', 'TIME'],
    ]
  );
  assert.deepEqual(
    [history[3].milestone_a, history[3].milestone_b, history[3].milestone_c],
    [M.a, M.b, M.c]
  );
  assert.equal(history[3].evaluated_at, M.c);
  assert.equal(history[0].delivered_at, DELIVERED.toISOString());
});

test('AC-MIS-02-02 a policy change recomputes milestones under the new version and keeps the old entry', () => {
  const now = at(M.c); // overdue under policy 1
  const slower = { ...TERMS, policy_version_id: POLICY_2, transfer_lag_business_days: 10 };
  const history = run([input({ now }), input({ now, terms: slower })]);
  assert.deepEqual(
    history.map((e) => [e.outcome, e.policy_version_id, e.causes.join('+')]),
    [
      ['OVERDUE_MISSING_COD_SUSPECTED', POLICY_1, 'INITIAL'],
      ['BATCH_CLOSED_WAITING_TRANSFER', POLICY_2, 'POLICY'],
    ]
  );
  assert.equal(history[0].milestone_c, M.c);
  assert.notEqual(history[1].milestone_c, M.c);
  // A broken replacement policy fails closed to DATA_INCOMPLETE, still as a new entry.
  const broken = { ...TERMS, policy_version_id: POLICY_2, batch_weekdays: [] };
  const e = appended(decideReevaluation(history[0], input({ now, terms: broken })));
  assert.deepEqual(
    [e.outcome, e.reason_code, e.milestone_a],
    ['DATA_INCOMPLETE', 'INVALID_SETTLEMENT_POLICY', null]
  );
});

test('AC-MIS-02-03 data changes: delivery time, exclusion verdict and a statement line arriving or leaving', () => {
  const now = at(M.c);
  const first = appended(decideReevaluation(null, input({ now, delivered_at: null })));
  assert.deepEqual([first.outcome, first.reason_code], ['DATA_INCOMPLETE', 'NO_DELIVERY_TIME']);
  const history = run([
    input({ now, delivered_at: null }),
    input({ now }),
    input({ now, valid_exclusion: true }),
    input({ now, valid_exclusion: true, has_statement_line: true }),
    input({ now, valid_exclusion: true, has_statement_line: true }), // unchanged: nothing
    input({ now, valid_exclusion: false, has_statement_line: true }),
    input({ now: at(M.c, 1) }),
  ]);
  assert.deepEqual(
    history.map((e) => [e.sequence, e.outcome, e.causes.join('+')]),
    [
      [1, 'DATA_INCOMPLETE', 'INITIAL'],
      [2, 'OVERDUE_MISSING_COD_SUSPECTED', 'DATA'],
      [3, 'VALID_EXCLUSION', 'DATA'],
      [4, 'STATEMENT_RECEIVED', 'DATA'],
      [5, 'STATEMENT_RECEIVED', 'DATA'],
      [6, 'OVERDUE_MISSING_COD_SUSPECTED', 'DATA'],
    ]
  );
  // A changed fact is recorded even when the state stays: exclusion before B is ignored (MIS-01 D6).
  const early = run([input({ now: at(M.a) }), input({ now: at(M.a), valid_exclusion: true })]);
  assert.deepEqual(
    early.map((e) => [e.outcome, e.valid_exclusion, e.causes.join('+')]),
    [
      ['ELIGIBLE_WAITING_BATCH', false, 'INITIAL'],
      ['ELIGIBLE_WAITING_BATCH', true, 'DATA'],
    ]
  );
  // Time and data together: both causes.
  const both = appended(
    decideReevaluation(early[1], input({ now: at(M.c), valid_exclusion: false }))
  );
  assert.deepEqual(
    [both.outcome, both.causes],
    ['OVERDUE_MISSING_COD_SUSPECTED', ['TIME', 'DATA']]
  );
});

test('AC-MIS-02-04 untracked lines are not recorded, an older clock never appends, bad input throws', () => {
  assert.deepEqual(decideReevaluation(null, input({ has_statement_line: true })), {
    kind: 'UNCHANGED',
  });
  const latest = appended(decideReevaluation(null, input({ now: at(M.b) })));
  assert.deepEqual(decideReevaluation(latest, input({ now: at(M.a) })), { kind: 'STALE' });
  assert.deepEqual(decideReevaluation(latest, input({ now: at(M.b) })), { kind: 'UNCHANGED' });
  assert.throws(() => decideReevaluation(latest, input({ now: new Date(Number.NaN) })), TypeError);
  assert.throws(
    () => decideReevaluation({ ...latest, sequence: 0 }, input({ now: at(M.c) })),
    TypeError
  );
});

test('AC-MIS-02-03 a fact that changes while the statement line stays present is still recorded (D2)', () => {
  const now = at(M.c);
  const received = run([input({ now }), input({ now, has_statement_line: true })]);
  assert.deepEqual(
    received.map((e) => e.outcome),
    ['OVERDUE_MISSING_COD_SUSPECTED', 'STATEMENT_RECEIVED']
  );
  const latest = received[1];
  // Delivery time corrected while the line remains: DATA.
  const corrected = appended(
    decideReevaluation(
      latest,
      input({ now, has_statement_line: true, delivered_at: at(DELIVERED.toISOString(), 3_600_000) })
    )
  );
  assert.deepEqual(
    [corrected.sequence, corrected.outcome, corrected.delivered_at, corrected.causes],
    [3, 'STATEMENT_RECEIVED', at(DELIVERED.toISOString(), 3_600_000).toISOString(), ['DATA']]
  );
  // Exclusion verdict changed while the line remains: DATA.
  const excluded = appended(
    decideReevaluation(latest, input({ now, has_statement_line: true, valid_exclusion: true }))
  );
  assert.deepEqual([excluded.outcome, excluded.causes], ['STATEMENT_RECEIVED', ['DATA']]);
  // Policy version changed while the line remains: POLICY.
  const repolicied = appended(
    decideReevaluation(
      latest,
      input({ now, has_statement_line: true, terms: { ...TERMS, policy_version_id: POLICY_2 } })
    )
  );
  assert.deepEqual(
    [repolicied.outcome, repolicied.policy_version_id, repolicied.causes],
    ['STATEMENT_RECEIVED', POLICY_2, ['POLICY']]
  );
  // Nothing changed while the line remains: UNCHANGED.
  assert.deepEqual(
    decideReevaluation(latest, input({ now: at(M.c, 1), has_statement_line: true })),
    { kind: 'UNCHANGED' }
  );
});

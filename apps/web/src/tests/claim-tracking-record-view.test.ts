import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClaimTracking } from '@shipde/contracts';
import type { RecordOutcome, StepCommand } from '@/features/claim-tracking/record-step-api';
import {
  RECORD_IDLE,
  RECORD_MESSAGES,
  REREAD,
  afterRecordAnswer,
  draftCommand,
  offeredSteps,
  recordLocked,
  type StepDraft,
} from '@/features/claim-tracking/record-view';
import { tracking } from './claim-tracking-fixture';

// FEAT-CLM-04 Slice B2 (D18-D20): which steps are offered, what is sent, and what is kept.
const claim = (over: Record<string, unknown>) => tracking(over) as unknown as ClaimTracking;
const draft = (over: Partial<StepDraft>): StepDraft => ({
  kind: 'CARRIER_RESPONSE',
  reference: '',
  outcome: 'ACCEPTED_FULL',
  amount: '',
  ...over,
});

test('AC-CLM-04-17: only the steps D3 allows for the shown status are offered', () => {
  const none = { carrier_reference: null };
  assert.deepEqual(offeredSteps(claim({ claim_status: 'SUBMITTED', ...none })), [
    'CARRIER_REFERENCE',
  ]);
  assert.deepEqual(offeredSteps(claim({ claim_status: 'IN_REVIEW' })), ['CARRIER_RESPONSE']);
  // Re-filed after a supplement: the reference is kept, so only a response.
  assert.deepEqual(offeredSteps(claim({ claim_status: 'SUBMITTED' })), ['CARRIER_RESPONSE']);
  assert.deepEqual(offeredSteps(claim({ claim_status: 'IN_REVIEW', requested_amount: 0 })), []);
  assert.deepEqual(offeredSteps(claim({ claim_status: 'REJECTED', accepted_amount: 0 })), [
    'SUPPLEMENT',
  ]);
  assert.deepEqual(offeredSteps(claim({ claim_status: 'ACCEPTED' })), ['SUPPLEMENT']);
  assert.deepEqual(offeredSteps(claim({ claim_status: 'ACCEPTED', accepted_amount: 300000 })), []);
  for (const status of ['DRAFT', 'CLOSED'])
    assert.deepEqual(offeredSteps(claim({ claim_status: status, ...none })), []);
});

test('AC-CLM-04-17: each draft becomes one closed body; invalid input sends nothing', () => {
  assert.deepEqual(draftCommand(draft({ kind: 'SUPPLEMENT' }), 300000), {
    command: { kind: 'SUPPLEMENT' },
  });
  assert.deepEqual(
    draftCommand(draft({ kind: 'CARRIER_REFERENCE', reference: ' GHN-CLM/2026.001 ' }), 300000),
    { command: { kind: 'CARRIER_REFERENCE', carrier_reference: 'GHN-CLM/2026.001' } }
  );
  for (const reference of ['', '-GHN', 'GHN 01', 'x'.repeat(65), 'GHN#1'])
    assert.ok('error' in draftCommand(draft({ kind: 'CARRIER_REFERENCE', reference }), 300000));
  assert.deepEqual(draftCommand(draft({ outcome: 'REJECTED', amount: '5' }), 300000), {
    command: { kind: 'CARRIER_RESPONSE', outcome: 'REJECTED' },
  });
  assert.deepEqual(draftCommand(draft({ outcome: 'ACCEPTED_PARTIAL', amount: '150000' }), 300000), {
    command: { kind: 'CARRIER_RESPONSE', outcome: 'ACCEPTED_PARTIAL', accepted_amount: 150000 },
  });
  for (const amount of ['0', '', '1.5', '1e3', '-5', '300000', '300001', '99999999999999999'])
    assert.ok(
      'error' in draftCommand(draft({ outcome: 'ACCEPTED_PARTIAL', amount }), 300000),
      amount
    );
});

const COMMAND: StepCommand = { kind: 'SUPPLEMENT' };
const sending = { ...RECORD_IDLE, key: 'k'.repeat(32), command: COMMAND, sending: true };
const answer = (kind: RecordOutcome['kind']): RecordOutcome => ({ kind, correlationId: 'c' });

test('AC-CLM-04-19: every settled answer drops the key and re-reads the timeline', () => {
  for (const kind of [
    'recorded',
    'reference-set',
    'reference-required',
    'incomplete',
    'decrease',
    'state',
    'key-conflict',
    'out-of-range',
  ] as const) {
    const next = afterRecordAnswer(sending, answer(kind));
    assert.equal(next.key, null, kind);
    assert.equal(next.command, null, kind);
    assert.equal(recordLocked(next), false, kind);
    assert.ok(REREAD.has(kind), kind);
  }
  // Each refusal has its own message.
  const titles = new Set(Object.values(RECORD_MESSAGES).map(([, title]) => title));
  assert.equal(titles.size, Object.keys(RECORD_MESSAGES).length);
});

test('AC-CLM-04-20: unknown keeps key and command; 403, 404 and replaced lock the forms', () => {
  const unknown = afterRecordAnswer(sending, answer('unknown'));
  assert.equal(unknown.key, sending.key);
  assert.equal(unknown.command, COMMAND);
  assert.equal(recordLocked(unknown), true);
  for (const kind of ['forbidden', 'not-found', 'replaced'] as const) {
    const next = afterRecordAnswer(sending, answer(kind));
    assert.equal(next.key, null);
    assert.equal(recordLocked(next), true, kind);
    assert.ok(!REREAD.has(kind));
  }
  assert.equal(recordLocked(sending), true);
});

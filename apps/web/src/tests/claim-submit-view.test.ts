import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SubmitKind } from '@/features/claim-submit/submit-claim-api';
import { IDLE, afterAnswer, submitView } from '@/features/claim-submit/submit-view';

// FEAT-CLM-03 Slice B (D11, D12): actions and messages derive from the state alone.
const held = { key: 'a'.repeat(32), sending: false, outcome: null };
const answer = (kind: SubmitKind) =>
  afterAnswer({ ...held, sending: true }, { kind, correlationId: 'c' });

test('AC-CLM-03-08: the idle screen offers confirm and nothing else', () => {
  assert.deepEqual(submitView(IDLE), {
    canConfirm: true,
    canRetry: false,
    tone: null,
    title: null,
    detail: null,
  });
});

test('AC-CLM-03-09: while sending neither confirm nor retry is offered', () => {
  const view = submitView({ ...held, sending: true });
  assert.equal(view.canConfirm, false);
  assert.equal(view.canRetry, false);
});

test('AC-CLM-03-10..13: settled and locked outcomes drop the key and offer no action', () => {
  for (const kind of [
    'submitted',
    'already',
    'expired',
    'incomplete',
    'policy',
    'evidence',
    'forbidden',
    'not-found',
    'replaced',
  ] as const) {
    const state = answer(kind);
    assert.equal(state.key, null, kind);
    const view = submitView(state);
    assert.equal(view.canConfirm, false, kind);
    assert.equal(view.canRetry, false, kind);
    assert.ok(view.title && view.detail, kind);
  }
  assert.equal(submitView(answer('submitted')).tone, 'ok');
  assert.match(submitView(answer('submitted')).detail ?? '', /thủ công/);
});

test('AC-CLM-03-15: an unknown outcome keeps the key and offers only retry', () => {
  const state = answer('unknown');
  assert.equal(state.key, held.key);
  const view = submitView(state);
  assert.equal(view.canRetry, true);
  assert.equal(view.canConfirm, false);
});

test('a refused request (400/413) settles with no write and offers a new confirm', () => {
  const state = answer('rejected');
  assert.equal(state.key, null);
  assert.equal(submitView(state).canConfirm, true);
});

test('AC-CLM-03-14: a 401 shows nothing in the section (the page shows sign-in)', () => {
  const view = submitView(answer('session'));
  assert.equal(view.title, null);
  assert.equal(view.canRetry, false);
});

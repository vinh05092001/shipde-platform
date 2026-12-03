import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DraftAnswer, ServerDraft } from '@/features/support/draft-api';
import {
  AUTOSAVE_DELAY_MS,
  EMPTY,
  step,
  type DraftEffect,
  type DraftEvent,
  type DraftSnapshot,
} from '@/features/support/draft-machine';

// FEAT-COM-08 B: one test per transition of the support draft machine (pure, no transport).
const ID = 'm:u';
const text = (subject: string) => ({ subject, description: '' });
const server = (version: number, subject: string): ServerDraft => ({
  version,
  fields: text(subject),
  savedAt: '2026-12-02T03:04:05.000Z',
});
const drafted = (version: number, subject: string): DraftAnswer => ({
  kind: 'draft',
  draft: server(version, subject),
});
const failed: DraftAnswer = { kind: 'failed' };
const gone: DraftAnswer = { kind: 'discarded' };
const due = (v: number) => ({ [ID]: { version: v, values: text('mine'), verify: false } });
/** Attached, read, typed: the usual state before a save. */
const typed = (over: Partial<DraftSnapshot> = {}): DraftSnapshot => ({
  ...EMPTY,
  identity: ID,
  attached: true,
  known: true,
  values: text('mine'),
  version: 1,
  dirty: true,
  ...over,
});
const run = (s: DraftSnapshot, ...events: DraftEvent[]) => {
  let effects: DraftEffect[] = [];
  for (const event of events) [s, effects] = step(s, event);
  return { s, fx: effects };
};
const kinds = (fx: DraftEffect[]) => fx.map((effect) => effect.type);
const writes = (fx: DraftEffect[]) => fx.filter((e) => e.type === 'save' || e.type === 'discard');

test('attach: another identity starts empty; the same one keeps text and offer; both read', () => {
  const other = run(typed({ identity: 'm:x' }), { type: 'attach', identity: ID });
  assert.equal(other.s.values.subject, '');
  assert.deepEqual(other.fx.at(-1), { type: 'load', discardFirst: false });
  const offer = { kind: 'conflict' as const, draft: server(2, 'theirs') };
  const kept = run(typed({ attached: false, offer }), { type: 'attach', identity: ID });
  assert.equal(kept.s.values.subject, 'mine');
  assert.equal(kept.s.offer, offer);
  assert.equal(kept.s.version, 1);
  assert.equal(kept.s.known, false);
  const pending = run(typed({ pendingDiscard: due(1) }), { type: 'attach', identity: ID });
  assert.deepEqual(pending.fx.at(-1), { type: 'load', discardFirst: true });
});

test('detach: the text stays, nothing is sent, the timer stops', () => {
  const { s, fx } = run(typed({ inFlight: true }), { type: 'detach' });
  assert.equal(s.values.subject, 'mine');
  assert.equal(s.attached, false);
  assert.equal(s.inFlight, false);
  assert.deepEqual(kinds(fx), ['cancel']);
});

const reading = (over: Partial<DraftSnapshot> = {}) =>
  typed({ known: false, loading: true, ...over });
const read = (s: DraftSnapshot, answer: DraftAnswer | null) => run(s, { type: 'loaded', answer });

test('loaded none: known with no base; unsent text is saved as a new draft', () => {
  const { s, fx } = read(reading(), { kind: 'none' });
  assert.deepEqual([s.version, s.known], [null, true]);
  assert.deepEqual(fx, [{ type: 'schedule', delay: 0 }]);
});

test('loaded draft equal to the text: saved at its version', () => {
  const { s } = read(reading({ version: null }), drafted(4, 'mine'));
  assert.deepEqual([s.version, s.dirty, s.phase], [4, false, 'saved']);
});

test('loaded draft with an empty form: recover offer, base version unchanged', () => {
  const { s, fx } = read(reading({ values: text(''), version: null }), drafted(2, 'old'));
  assert.deepEqual([s.offer?.kind, s.version, fx], ['recover', null, []]);
});

test('loaded draft at the text base version: the text is sent on top of it', () => {
  const { s, fx } = read(reading(), drafted(1, 'older'));
  assert.equal(s.offer, null);
  assert.deepEqual(fx, [{ type: 'schedule', delay: 0 }]);
});

test('loaded newer draft: conflict offer, base version unchanged, nothing sent', () => {
  const { s, fx } = read(reading(), drafted(2, 'theirs'));
  assert.deepEqual([s.offer?.kind, s.version, fx], ['conflict', 1, []]);
});

test('loaded failure, malformed or dropped: error state, unknown, no write', () => {
  for (const answer of [failed, null, { kind: 'discarded' } as DraftAnswer]) {
    const { s, fx } = read(reading(), answer);
    assert.deepEqual([s.known, s.phase, writes(fx)], [false, 'failed', []]);
  }
  const late = read(typed({ known: false }), drafted(9, 'x'));
  assert.equal(late.s.version, 1, 'an answer nobody waits for is ignored');
});

test('loaded 403 blocks; 401 leaves the text for the next sign-in', () => {
  assert.equal(read(reading(), { kind: 'forbidden' }).s.blocked, true);
  const signedOut = read(reading(), { kind: 'unauthenticated' });
  assert.deepEqual([signedOut.s.values.subject, writes(signedOut.fx)], ['mine', []]);
});

test('preDiscarded: only a confirmed discard lets the read run', () => {
  const pending = typed({ known: false, loading: true, pendingDiscard: due(1), values: text('') });
  const ok = run(pending, { type: 'preDiscarded', sent: 1, answer: { kind: 'discarded' } });
  assert.deepEqual(ok.s.pendingDiscard, {});
  assert.deepEqual(ok.fx, [{ type: 'load', discardFirst: false }]);
  const ko = run(pending, { type: 'preDiscarded', sent: 1, answer: failed });
  assert.deepEqual(ko.s.pendingDiscard, due(1));
  assert.equal(ko.s.phase, 'failed');
  assert.deepEqual(ko.fx, []);
});

test('edit: dirty, debounced, and a failed read is retried', () => {
  const { s, fx } = run(typed({ dirty: false, phase: 'saved' }), {
    type: 'edit',
    values: text('more'),
  });
  assert.equal(s.dirty, true);
  assert.equal(s.phase, 'idle');
  assert.deepEqual(fx, [{ type: 'schedule', delay: AUTOSAVE_DELAY_MS }]);
  const retry = run(typed({ known: false }), { type: 'edit', values: text('x') });
  assert.equal(retry.s.loading, true);
  assert.deepEqual(kinds(retry.fx), ['schedule', 'load']);
});

test('tick: saves only when attached, known, dirty, unpaused, without offer or request', () => {
  const ok = run(typed(), { type: 'tick' });
  assert.deepEqual(ok.fx.at(-1), {
    type: 'save',
    version: 1,
    values: text('mine'),
    keepalive: false,
  });
  assert.equal(ok.s.phase, 'saving');
  const offer = { kind: 'conflict' as const, draft: server(2, 'theirs') };
  for (const over of [
    { attached: false },
    { known: false },
    { dirty: false },
    { paused: true },
    { blocked: true },
    { inFlight: true },
    { offer },
  ]) {
    assert.deepEqual(run(typed(over), { type: 'tick' }).fx, [], JSON.stringify(over));
  }
});

test('flush: saves now, or queues the latest text after the PUT in flight', () => {
  assert.deepEqual(run(typed({ dirty: false }), { type: 'flush', keepalive: true }).fx, []);
  const now = run(typed(), { type: 'flush', keepalive: true });
  assert.equal((now.fx.at(-1) as { keepalive: boolean }).keepalive, true);
  const queued = run(typed({ inFlight: true }), { type: 'flush', keepalive: true });
  assert.equal(queued.s.flush, 'keepalive');
  assert.deepEqual(queued.fx, []);
});

test('saved 200: version moves; newer text is debounced, or sent at once after a flush', () => {
  const sent = text('mine');
  const exact = run(typed({ inFlight: true }), { type: 'saved', sent, answer: drafted(2, 'mine') });
  assert.equal(exact.s.version, 2);
  assert.equal(exact.s.dirty, false);
  const newer = typed({ inFlight: true, values: text('mine+') });
  const later = run(newer, { type: 'saved', sent, answer: drafted(2, 'mine') });
  assert.deepEqual(later.fx, [{ type: 'schedule', delay: AUTOSAVE_DELAY_MS }]);
  const flushed = run(
    { ...newer, flush: 'normal' },
    { type: 'saved', sent, answer: drafted(2, 'mine') }
  );
  assert.deepEqual(flushed.fx.at(-1), {
    type: 'save',
    version: 2,
    values: text('mine+'),
    keepalive: false,
  });
});

test('saved 409: null or DRAFT_DISCARDED starts a new draft once; otherwise a read', () => {
  const sent = text('mine');
  const nul: DraftAnswer = { kind: 'conflict', currentVersion: null };
  const once = run(typed({ inFlight: true }), { type: 'saved', sent, answer: nul });
  assert.equal(once.s.version, null);
  assert.deepEqual(once.fx, [{ type: 'schedule', delay: 0 }]);
  const twice = run(typed({ inFlight: true, retry: 'used' }), { type: 'saved', sent, answer: nul });
  assert.deepEqual(twice.fx, [], 'one automatic retry per user action');
  assert.equal(twice.s.retry, 'stopped');
  const conflict = run(typed({ inFlight: true }), {
    type: 'saved',
    sent,
    answer: { kind: 'conflict', currentVersion: 3 },
  });
  assert.equal(conflict.s.version, 1, 'the base waits for the user');
  assert.deepEqual(conflict.fx, [{ type: 'load', discardFirst: false }]);
  // DRAFT_DISCARDED: no read; the new draft starts from the tombstone's version, once.
  const tmb: DraftAnswer = { kind: 'tombstone', version: 4 };
  const held = run(typed({ inFlight: true }), { type: 'saved', sent, answer: tmb });
  assert.deepEqual([held.s.version, held.fx], [4, [{ type: 'schedule', delay: 0 }]]);
  const again = run(typed({ inFlight: true, retry: 'used' }), { type: 'saved', sent, answer: tmb });
  assert.equal(again.s.retry, 'stopped');
});

test('saved failure, 401 or dropped: the text and its base stay, nothing more is sent', () => {
  for (const answer of [failed, { kind: 'unauthenticated' } as DraftAnswer, null]) {
    const { s, fx } = run(typed({ inFlight: true, flush: 'normal' }), {
      type: 'saved',
      sent: text('mine'),
      answer,
    });
    assert.equal(s.version, 1);
    assert.equal(s.dirty, true);
    assert.equal(s.phase, answer?.kind === 'failed' ? 'failed' : 'idle');
    assert.deepEqual(writes(fx), []);
  }
  const blocked = run(typed({ inFlight: true }), {
    type: 'saved',
    sent: text('mine'),
    answer: { kind: 'forbidden' },
  });
  assert.equal(blocked.s.blocked, true);
});

test('choose: restore and keep move the base; discard waits for the DELETE', () => {
  const conflict = { kind: 'conflict' as const, draft: server(5, 'theirs') };
  const restore = run(typed({ offer: conflict }), { type: 'choose', choice: 'restore' });
  assert.equal(restore.s.values.subject, 'theirs');
  assert.equal(restore.s.version, 5);
  const keep = run(typed({ offer: conflict }), { type: 'choose', choice: 'keep' });
  assert.equal(keep.s.version, 5);
  assert.equal(keep.s.values.subject, 'mine');
  assert.deepEqual(keep.fx, [{ type: 'schedule', delay: 0 }]);
  assert.deepEqual(run(typed({ offer: conflict }), { type: 'choose', choice: 'discard' }).fx, []);
  const recover = { kind: 'recover' as const, draft: server(2, 'old') };
  const blank = typed({ offer: recover, values: text(''), dirty: false, version: null });
  const discard = run(blank, { type: 'choose', choice: 'discard' });
  assert.equal(discard.s.discard, 'sending');
  assert.equal(discard.s.offer, recover);
  assert.deepEqual(discard.fx, [{ type: 'discard', version: 2 }]);
  assert.deepEqual(run(discard.s, { type: 'choose', choice: 'restore' }).s, discard.s);
});

test('discarded: only a 204/404 clears the offer; a failure keeps it and says so', () => {
  const recover = { kind: 'recover' as const, draft: server(2, 'old') };
  const sending = typed({ offer: recover, values: text(''), dirty: false, discard: 'sending' });
  const ok = run(sending, { type: 'discarded', answer: { kind: 'discarded' } });
  assert.deepEqual([ok.s.offer, ok.s.version], [null, null]);
  for (const answer of [failed, null, { kind: 'unauthenticated' } as DraftAnswer]) {
    const ko = run(sending, { type: 'discarded', answer });
    assert.equal(ko.s.offer, recover);
    assert.equal(ko.s.discard, 'failed');
  }
});

test('pause: frozen text is not saved; release schedules it', () => {
  const frozen = run(typed(), { type: 'pause', frozen: true });
  assert.deepEqual(run(frozen.s, { type: 'tick' }).fx, []);
  const released = run(frozen.s, { type: 'pause', frozen: false });
  assert.deepEqual(released.fx, [{ type: 'schedule', delay: AUTOSAVE_DELAY_MS }]);
});

test('submitted: the text is done with; the discard stays pending until confirmed', () => {
  const { s, fx } = run(typed(), { type: 'submitted', identity: ID });
  assert.equal(s.values.subject, '');
  assert.deepEqual(s.pendingDiscard, due(1));
  assert.deepEqual(kinds(fx), ['cancel', 'forget']);
  const kept = run(s, { type: 'submitDiscarded', identity: ID, sent: 1, answer: failed });
  assert.deepEqual(kept.s.pendingDiscard, due(1));
  const done = run(s, { type: 'submitDiscarded', identity: ID, sent: 1, answer: gone });
  assert.deepEqual(done.s.pendingDiscard, {});
});

test('leave: clean text is forgotten; unsent text is flushed and kept until its 200', () => {
  const clean = run(typed({ dirty: false }), { type: 'leave' });
  assert.equal(clean.s.values.subject, '');
  assert.deepEqual(kinds(clean.fx), ['cancel', 'forget']);
  const dirty = run(typed(), { type: 'leave' });
  assert.equal(dirty.s.values.subject, 'mine');
  assert.equal(dirty.fx.at(-1)?.type, 'save');
  const done = run(dirty.s, { type: 'saved', sent: text('mine'), answer: drafted(2, 'mine') });
  assert.equal(done.s.values.subject, '');
  assert.equal(done.fx.at(-1)?.type, 'forget');
  const failedSave = run(dirty.s, { type: 'saved', sent: text('mine'), answer: failed });
  assert.equal(failedSave.s.values.subject, 'mine', 'a failed flush never erases the text');
  const back = run(dirty.s, { type: 'enter' });
  assert.equal(back.s.left, false);
  const offer = { kind: 'conflict' as const, draft: server(2, 'theirs') };
  assert.equal(run(typed({ dirty: false, offer }), { type: 'leave' }).s.offer, offer);
});

import type { DraftAnswer, DraftFields, ServerDraft } from './draft-api';

/**
 * FEAT-COM-08 B: the support draft as an explicit state machine. `step` is pure: it returns the
 * next snapshot and the effects (timers, requests) that draft-store.ts runs. Invariants:
 * - text that the server has not confirmed is never erased (only a created ticket clears it);
 * - `version` (the base the text is sent with) moves only on a 200, a strict 409 null, a read
 *   that matches the text, a confirmed discard or the user's own choice;
 * - only a decoded success counts as saved or discarded; anything else keeps the state.
 */
export interface DraftOffer {
  /** `recover`: a saved draft and an empty form. `conflict`: the saved draft differs from the text. */
  readonly kind: 'recover' | 'conflict';
  readonly draft: ServerDraft;
}

export interface DraftSnapshot {
  /** `merchant:user` who typed the text; another identity never sees or sends it. */
  readonly identity: string | null;
  readonly values: DraftFields;
  /** Server version the text is based on (null: no live draft). */
  readonly version: number | null;
  /** The current session has read the server draft, so `version` may be sent. */
  readonly known: boolean;
  /** The text differs from the last 200. */
  readonly dirty: boolean;
  readonly savedAt: string | null;
  readonly phase: 'idle' | 'saving' | 'saved' | 'failed';
  readonly offer: DraftOffer | null;
  /** The recovery prompt's DELETE: in flight, or refused (the offer stays). */
  readonly discard: 'idle' | 'sending' | 'failed';
  /** 403: this user may not keep drafts of the form; nothing more is sent. */
  readonly blocked: boolean;
  readonly attached: boolean;
  readonly loading: boolean;
  readonly inFlight: boolean;
  /** A flush (leave, hide) arrived while a PUT was in flight: send the latest text right after. */
  readonly flush: 'none' | 'normal' | 'keepalive';
  readonly paused: boolean;
  /** The form left the page: forget the text once nothing is unsent. */
  readonly left: boolean;
  readonly nullRetried: boolean;
  /** Identity whose post-create DELETE is not confirmed yet; retried before its next read. */
  readonly pendingDiscard: string | null;
}

export type DraftEvent =
  | { type: 'attach'; identity: string }
  | { type: 'detach' }
  | { type: 'loaded'; answer: DraftAnswer | null }
  | { type: 'preDiscarded'; answer: DraftAnswer | null }
  | { type: 'edit'; values: DraftFields }
  | { type: 'tick' }
  | { type: 'flush'; keepalive: boolean }
  | { type: 'saved'; sent: DraftFields; answer: DraftAnswer | null }
  | { type: 'choose'; choice: 'restore' | 'keep' | 'discard' }
  | { type: 'discarded'; answer: DraftAnswer | null }
  | { type: 'pause'; frozen: boolean }
  | { type: 'submitted'; identity: string }
  | { type: 'submitDiscarded'; identity: string; answer: DraftAnswer | null }
  | { type: 'enter' }
  | { type: 'leave' };

export type DraftEffect =
  | { type: 'schedule'; delay: number }
  | { type: 'cancel' }
  | { type: 'load'; discardFirst: boolean }
  | { type: 'save'; version: number | null; values: DraftFields; keepalive: boolean }
  | { type: 'discard' }
  | { type: 'forget' };

export const AUTOSAVE_DELAY_MS = 1000;
const NO_TEXT: DraftFields = Object.freeze({ subject: '', description: '' });
export const EMPTY: DraftSnapshot = Object.freeze({
  identity: null,
  values: NO_TEXT,
  version: null,
  known: false,
  dirty: false,
  savedAt: null,
  phase: 'idle',
  offer: null,
  discard: 'idle',
  blocked: false,
  attached: false,
  loading: false,
  inFlight: false,
  flush: 'none',
  paused: false,
  left: false,
  nullRetried: false,
  pendingDiscard: null,
});

const isBlank = (v: DraftFields) => v.subject === '' && v.description === '';
const same = (a: DraftFields, b: DraftFields) =>
  a.subject === b.subject && a.description === b.description;
const ready = (s: DraftSnapshot) =>
  s.attached && s.known && s.dirty && !s.offer && !s.blocked && !s.inFlight && !s.paused;

function startSave(s: DraftSnapshot, fx: DraftEffect[], keepalive: boolean): DraftSnapshot {
  if (!ready(s)) return s;
  fx.push({ type: 'cancel' }, { type: 'save', version: s.version, values: s.values, keepalive });
  return { ...s, inFlight: true, phase: 'saving', flush: 'none' };
}

function forbid(s: DraftSnapshot, fx: DraftEffect[]): DraftSnapshot {
  fx.push({ type: 'cancel' });
  return { ...s, blocked: true, phase: 'idle', loading: false, inFlight: false };
}

function loaded(s: DraftSnapshot, answer: DraftAnswer | null, fx: DraftEffect[]): DraftSnapshot {
  const n: DraftSnapshot = { ...s, loading: false, phase: 'idle' };
  if (answer?.kind === 'forbidden') return forbid(n, fx);
  if (answer?.kind === 'unauthenticated') return n;
  if (answer?.kind === 'none') {
    if (n.dirty) fx.push({ type: 'schedule', delay: 0 });
    return { ...n, known: true, version: null, offer: null };
  }
  if (answer?.kind !== 'draft') return { ...n, phase: 'failed' };
  const draft = answer.draft;
  if (same(n.values, draft.fields)) {
    const { version, savedAt } = draft;
    return { ...n, known: true, version, savedAt, dirty: false, offer: null, phase: 'saved' };
  }
  if (isBlank(n.values)) return { ...n, known: true, offer: { kind: 'recover', draft } };
  if (n.version === draft.version) {
    // Text typed on top of this very draft before the session ended: send it now.
    fx.push({ type: 'schedule', delay: 0 });
    return { ...n, known: true, dirty: true, offer: null };
  }
  // A newer draft: show it; the base version stays until the user picks.
  return { ...n, known: true, offer: { kind: 'conflict', draft } };
}

function saved(
  s: DraftSnapshot,
  sent: DraftFields,
  answer: DraftAnswer | null,
  fx: DraftEffect[]
): DraftSnapshot {
  let n: DraftSnapshot = { ...s, inFlight: false };
  if (answer?.kind === 'forbidden') return forbid(n, fx);
  if (answer?.kind === 'draft') {
    const { version, savedAt } = answer.draft;
    n = { ...n, version, savedAt, nullRetried: false, phase: 'saved' };
    n = { ...n, dirty: !same(n.values, sent) };
  } else if (answer?.kind === 'conflict' && answer.currentVersion === null && !n.nullRetried) {
    // No live draft any more (expired or discarded elsewhere): start a new one once.
    n = { ...n, nullRetried: true, version: null, phase: 'idle' };
  } else if (answer?.kind === 'conflict') {
    // Another tab or device saved since this text was read: read it and let the user pick.
    fx.push({ type: 'load', discardFirst: false });
    return { ...n, known: false, loading: true, phase: 'idle' };
  } else {
    return { ...n, phase: answer?.kind === 'failed' ? 'failed' : 'idle' };
  }
  if (!n.dirty) return n;
  if (n.flush !== 'none') return startSave(n, fx, n.flush === 'keepalive');
  fx.push({ type: 'schedule', delay: n.version === null ? 0 : AUTOSAVE_DELAY_MS });
  return n;
}

function flush(s: DraftSnapshot, keepalive: boolean, fx: DraftEffect[]): DraftSnapshot {
  if (!s.dirty) return s;
  if (s.inFlight) {
    return { ...s, flush: keepalive || s.flush === 'keepalive' ? 'keepalive' : 'normal' };
  }
  return startSave(s, fx, keepalive);
}

function load(s: DraftSnapshot, fx: DraftEffect[]): DraftSnapshot {
  fx.push({ type: 'load', discardFirst: s.pendingDiscard === s.identity });
  return { ...s, known: false, loading: true };
}

function transition(s: DraftSnapshot, e: DraftEvent, fx: DraftEffect[]): DraftSnapshot {
  switch (e.type) {
    case 'attach': {
      // Another identity starts from nothing; the same one keeps its text and any open offer.
      const base =
        s.identity === e.identity
          ? s
          : { ...EMPTY, identity: e.identity, paused: s.paused, left: s.left };
      fx.push({ type: 'cancel' });
      const n: DraftSnapshot = { ...base, pendingDiscard: s.pendingDiscard, attached: true };
      const fresh = { blocked: false, discard: 'idle', inFlight: false, flush: 'none' } as const;
      return load({ ...n, ...fresh, phase: 'idle' }, fx);
    }
    case 'detach':
      fx.push({ type: 'cancel' });
      return {
        ...s,
        attached: false,
        known: false,
        loading: false,
        inFlight: false,
        flush: 'none',
        phase: 'idle',
        discard: 'idle',
      };
    case 'loaded':
      return s.loading ? loaded(s, e.answer, fx) : s;
    case 'preDiscarded':
      if (!s.loading) return s;
      if (e.answer?.kind === 'discarded') return load({ ...s, pendingDiscard: null }, fx);
      if (e.answer?.kind === 'forbidden') return forbid(s, fx);
      return { ...s, loading: false, phase: e.answer?.kind === 'failed' ? 'failed' : 'idle' };
    case 'edit': {
      fx.push({ type: 'schedule', delay: AUTOSAVE_DELAY_MS });
      const n = { ...s, values: e.values, dirty: true };
      const phase = n.phase === 'saved' ? 'idle' : n.phase;
      // A failed read is retried on the next keystroke; nothing is sent before it succeeds.
      const retry = n.attached && !n.known && !n.loading && !n.blocked;
      return retry ? load({ ...n, phase }, fx) : { ...n, phase };
    }
    case 'tick':
      return startSave(s, fx, false);
    case 'flush':
      return flush(s, e.keepalive, fx);
    case 'saved':
      return s.inFlight ? saved(s, e.sent, e.answer, fx) : s;
    case 'choose': {
      const offer = s.offer;
      if (!offer || !s.attached || s.blocked || s.discard === 'sending') return s;
      if (e.choice === 'restore') {
        const { fields: values, version, savedAt } = offer.draft;
        const n: DraftSnapshot = { ...s, values, version, savedAt, dirty: false, offer: null };
        return { ...n, phase: 'saved', discard: 'idle' };
      }
      if (e.choice === 'keep' && offer.kind === 'conflict') {
        fx.push({ type: 'schedule', delay: 0 });
        return { ...s, version: offer.draft.version, offer: null, dirty: true, discard: 'idle' };
      }
      if (e.choice === 'discard' && offer.kind === 'recover') {
        fx.push({ type: 'discard' });
        return { ...s, discard: 'sending' };
      }
      return s;
    }
    case 'discarded':
      if (s.discard !== 'sending') return s;
      if (e.answer?.kind === 'forbidden') return { ...forbid(s, fx), discard: 'failed' };
      if (e.answer?.kind !== 'discarded') return { ...s, discard: 'failed' };
      if (s.dirty) fx.push({ type: 'schedule', delay: 0 });
      return { ...s, discard: 'idle', offer: null, version: null, savedAt: null };
    case 'pause':
      if (!e.frozen && s.dirty) fx.push({ type: 'schedule', delay: AUTOSAVE_DELAY_MS });
      return { ...s, paused: e.frozen };
    case 'submitted':
      // The ticket exists: its text is done with. The DELETE is confirmed by submitDiscarded.
      fx.push({ type: 'cancel' }, { type: 'forget' });
      return { ...EMPTY, identity: e.identity, paused: s.paused, pendingDiscard: e.identity };
    case 'submitDiscarded':
      return e.answer?.kind === 'discarded' && s.pendingDiscard === e.identity
        ? { ...s, pendingDiscard: null }
        : s;
    case 'enter':
      return { ...s, left: false };
    case 'leave':
      return flush({ ...s, left: true }, false, fx);
  }
}

/** One transition. A left form whose text the server holds is forgotten (read again on return). */
export function step(s: DraftSnapshot, e: DraftEvent): [DraftSnapshot, DraftEffect[]] {
  const fx: DraftEffect[] = [];
  const n = transition(s, e, fx);
  const settled = !n.dirty && !n.inFlight && !n.offer && n.discard !== 'sending';
  if (n.left && n.attached && settled) {
    fx.push({ type: 'cancel' }, { type: 'forget' });
    const { identity, paused, pendingDiscard } = n;
    return [Object.freeze({ ...EMPTY, identity, paused, pendingDiscard, left: true }), fx];
  }
  return [Object.freeze(n), fx];
}

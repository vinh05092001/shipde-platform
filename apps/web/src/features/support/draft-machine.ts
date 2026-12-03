import type { DraftAnswer, DraftFields, ServerDraft } from './draft-api';

/**
 * FEAT-COM-08 B: the support draft as an explicit state machine. `step` is pure: it returns the
 * next snapshot and the effects (timers, requests) that draft-store.ts runs. Invariants:
 * - text that the server has not confirmed is never erased (only a created ticket clears it);
 * - `version` (the base the text is sent with) moves only on a 200 echoing the text sent, a strict
 *   409 null or tombstone (one automatic retry per user action), a read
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
  /** One automatic PUT after a 409 per user action (edit, choice, sign-in); `stopped` sends none. */
  readonly retry: 'ready' | 'used' | 'stopped';
  /** The read in flight was started by a 409. */
  readonly reread: boolean;
  /** Identity whose post-create DELETE is not confirmed yet; retried before its next read. */
  readonly pendingDiscard: string | null;
}

export type DraftChoice = 'restore' | 'keep' | 'discard';
export type DraftEvent =
  | { type: 'attach'; identity: string }
  | { type: 'detach' }
  | { type: 'loaded'; answer: DraftAnswer | null }
  | { type: 'preDiscarded'; answer: DraftAnswer | null }
  | { type: 'edit'; values: DraftFields }
  | { type: 'tick' }
  | { type: 'flush'; keepalive: boolean }
  | { type: 'saved'; sent: DraftFields; answer: DraftAnswer | null }
  | { type: 'choose'; choice: DraftChoice }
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
  retry: 'ready',
  reread: false,
  pendingDiscard: null,
});

const isBlank = (v: DraftFields) => v.subject === '' && v.description === '';
const same = (a: DraftFields, b: DraftFields) =>
  a.subject === b.subject && a.description === b.description;
const held = (s: DraftSnapshot) =>
  s.offer !== null || s.blocked || s.inFlight || s.paused || s.retry === 'stopped';
const ready = (s: DraftSnapshot) => s.attached && s.known && s.dirty && !held(s);
/** No request or prompt action under way (a new session, or none). */
const QUIET = {
  loading: false,
  inFlight: false,
  flush: 'none',
  phase: 'idle',
  discard: 'idle',
} as const;

/** The choices the machine takes now; DraftPrompt enables exactly these (also after a 403). */
export function choices(s: DraftSnapshot): readonly DraftChoice[] {
  if (!s.offer || !s.attached || s.discard === 'sending') return [];
  return s.offer.kind === 'recover' ? ['restore', 'discard'] : ['restore', 'keep'];
}

/** Sends the text again at once; after a 409 that is the user action's one automatic retry. */
function resend(n: DraftSnapshot, automatic: boolean, fx: DraftEffect[]): DraftSnapshot {
  if (automatic && n.retry !== 'ready') return { ...n, retry: 'stopped', phase: 'failed' };
  fx.push({ type: 'schedule', delay: 0 });
  return automatic ? { ...n, retry: 'used' } : n;
}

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
  const n: DraftSnapshot = { ...s, loading: false, phase: 'idle', reread: false };
  if (answer?.kind === 'forbidden') return forbid(n, fx);
  if (answer?.kind === 'unauthenticated') return n;
  if (answer?.kind === 'none') {
    const gone: DraftSnapshot = { ...n, known: true, version: null, offer: null };
    return gone.dirty ? resend(gone, s.reread, fx) : gone;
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
    return resend({ ...n, known: true, dirty: true, offer: null }, s.reread, fx);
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
    // Only a 200 that echoes exactly the text sent confirms it. Other text is no confirmation:
    // the local copy, its base and its unsaved state stay, so it is never forgotten.
    if (!same(answer.draft.fields, sent)) return { ...n, phase: 'failed', flush: 'none' };
    const { version, savedAt } = answer.draft;
    n = { ...n, version, savedAt, retry: 'ready', phase: 'saved' };
    n = { ...n, dirty: !same(n.values, sent) };
  } else if (answer?.kind === 'tombstone' || answer?.kind === 'conflict') {
    // No live draft any more (expired, or discarded: then from the tombstone's version, D8).
    if (answer.kind === 'conflict' && answer.currentVersion !== null) {
      // Another tab or device saved since this text was read: read it and let the user pick.
      fx.push({ type: 'load', discardFirst: false });
      return { ...n, known: false, loading: true, reread: true, phase: 'idle' };
    }
    if (n.retry !== 'ready') return { ...n, retry: 'stopped', phase: 'failed', flush: 'none' };
    const version = answer.kind === 'tombstone' ? answer.version : null;
    n = { ...n, retry: 'used', version, phase: 'idle' };
  } else {
    return { ...n, phase: answer?.kind === 'failed' ? 'failed' : 'idle' };
  }
  if (!n.dirty) return n;
  if (n.flush !== 'none') return startSave(n, fx, n.flush === 'keepalive');
  // The resend after a 409 null or a tombstone goes at once; any other save waits for typing.
  fx.push({ type: 'schedule', delay: n.retry === 'used' ? 0 : AUTOSAVE_DELAY_MS });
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
  return { ...s, known: false, loading: true, reread: false };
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
      return load({ ...n, ...QUIET, blocked: false, retry: 'ready' }, fx);
    }
    case 'detach':
      fx.push({ type: 'cancel' });
      return { ...s, ...QUIET, attached: false, known: false };
    case 'loaded':
      return s.loading ? loaded(s, e.answer, fx) : s;
    case 'preDiscarded':
      if (!s.loading) return s;
      if (e.answer?.kind === 'discarded') return load({ ...s, pendingDiscard: null }, fx);
      if (e.answer?.kind === 'forbidden') return forbid(s, fx);
      return { ...s, loading: false, phase: e.answer?.kind === 'failed' ? 'failed' : 'idle' };
    case 'edit': {
      fx.push({ type: 'schedule', delay: AUTOSAVE_DELAY_MS });
      const n: DraftSnapshot = { ...s, values: e.values, dirty: true, retry: 'ready' };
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
      if (!offer || !choices(s).includes(e.choice)) return s;
      const n: DraftSnapshot = { ...s, retry: 'ready', discard: 'idle' };
      if (e.choice === 'restore') {
        const { fields: values, version, savedAt } = offer.draft;
        return { ...n, values, version, savedAt, dirty: false, offer: null, phase: 'saved' };
      }
      if (e.choice === 'keep') {
        fx.push({ type: 'schedule', delay: 0 });
        return { ...n, version: offer.draft.version, offer: null, dirty: true };
      }
      // After a 403 this user may neither keep nor discard drafts: the prompt closes without a
      // request and the server draft ends with its lifetime (D3, D9).
      if (s.blocked) return { ...n, offer: null };
      fx.push({ type: 'discard' });
      return { ...s, discard: 'sending' };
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

import type { DraftAnswer, DraftFields, ServerDraft } from './draft-api';

// FEAT-COM-08 B: the support draft machine's snapshot, events and effects (draft-machine.ts).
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
  /**
   * The create that may have committed (D8): its id and the text on screen when it was sent. Only a
   * DRAFT_DISCARDED answer naming this id (the server's `discarded_by_create`) proves it committed.
   */
  readonly creating: { readonly id: string; readonly values: DraftFields } | null;
}

export type DraftChoice = 'restore' | 'keep' | 'discard';
export type DraftEvent =
  | { type: 'attach'; identity: string }
  | { type: 'detach' }
  | { type: 'loaded'; answer: DraftAnswer | null }
  | { type: 'edit'; values: DraftFields }
  | { type: 'tick' }
  | { type: 'flush'; keepalive: boolean }
  | { type: 'saved'; sent: DraftFields; answer: DraftAnswer | null }
  | { type: 'choose'; choice: DraftChoice }
  | { type: 'discarded'; answer: DraftAnswer | null }
  | { type: 'pause'; frozen: boolean }
  | { type: 'creating'; id: string }
  | { type: 'not-created' }
  | { type: 'submitted'; identity: string }
  | { type: 'enter' }
  | { type: 'leave' };

export type DraftEffect =
  | { type: 'schedule'; delay: number }
  | { type: 'cancel' }
  | { type: 'load' }
  | { type: 'save'; version: number | null; values: DraftFields; keepalive: boolean }
  | { type: 'discard'; version: number }
  | { type: 'forget' };

export const AUTOSAVE_DELAY_MS = 1000;
export const NO_TEXT: DraftFields = Object.freeze({ subject: '', description: '' });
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
  creating: null,
});

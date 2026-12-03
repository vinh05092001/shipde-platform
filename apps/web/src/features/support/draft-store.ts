import {
  discardDraft,
  readDraft,
  saveDraft,
  type DraftAnswer,
  type DraftFields,
  type ServerDraft,
} from './draft-api';

/** The signed-in session: token and shop from AuthContext, user id for the text's owner. */
export interface DraftOwner {
  readonly token: string;
  readonly merchantId: string;
  readonly userId: string;
}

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
  /** 403: this user may not keep drafts of the form; nothing more is sent. */
  readonly blocked: boolean;
}

export const AUTOSAVE_DELAY_MS = 1000;
const NO_TEXT: DraftFields = Object.freeze({ subject: '', description: '' });
const EMPTY: DraftSnapshot = Object.freeze({
  identity: null,
  values: NO_TEXT,
  version: null,
  known: false,
  dirty: false,
  savedAt: null,
  phase: 'idle',
  offer: null,
  blocked: false,
});

// Memory only, never browser storage (D8). The text outlives an AppShell remount and a sign-in
// of the same user in the same shop; every request and answer is bound to the session's token
// and shop and checked against the stored session before it is sent and when it returns.
let state: DraftSnapshot = EMPTY;
let session: DraftOwner | null = null;
let generation = 0;
let chain: Promise<void> = Promise.resolve();
let timer: ReturnType<typeof setTimeout> | null = null;
let saving = false;
let paused = false;
let nullRetried = false;
let signOut: (() => void) | null = null;
const controllers = new Set<AbortController>();
const listeners = new Set<() => void>();

function set(patch: Partial<DraftSnapshot>): void {
  state = Object.freeze({ ...state, ...patch });
  listeners.forEach((listener) => listener());
}

export const getDraftSnapshot = (): DraftSnapshot => state;
export const getServerDraftSnapshot = (): DraftSnapshot => EMPTY;
export function subscribeDraft(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The session the next request would carry (AuthContext's stored token and shop). */
function storedSession(): { token: string; merchantId: string } | null {
  try {
    const token = localStorage.getItem('shipde_token');
    const merchant: unknown = JSON.parse(localStorage.getItem('shipde_merchant') ?? 'null');
    const id = typeof merchant === 'object' && merchant !== null && 'id' in merchant;
    const merchantId = id ? (merchant as { id: unknown }).id : null;
    return token && typeof merchantId === 'string' ? { token, merchantId } : null;
  } catch {
    return null;
  }
}

/** Still the attached session, still the stored one (no other tab signed in) and no reset since. */
function current(owner: DraftOwner, gen: number): boolean {
  const stored = storedSession();
  return (
    gen === generation &&
    session === owner &&
    stored?.token === owner.token &&
    stored.merchantId === owner.merchantId
  );
}

const clearTimer = () => {
  if (timer) clearTimeout(timer);
  timer = null;
};
const isBlank = (v: DraftFields) => v.subject === '' && v.description === '';
const same = (a: DraftFields, b: DraftFields) =>
  a.subject === b.subject && a.description === b.description;

/** Draft requests run one at a time, so a discard always follows the save before it. */
function enqueue(owner: DraftOwner, task: (signal: AbortSignal) => Promise<DraftAnswer>) {
  const gen = generation;
  const run = async (): Promise<DraftAnswer | null> => {
    if (!current(owner, gen)) return null;
    const controller = new AbortController();
    controllers.add(controller);
    try {
      const answer = await task(controller.signal);
      return current(owner, gen) ? answer : null;
    } catch {
      return null;
    } finally {
      controllers.delete(controller);
    }
  };
  const result = chain.then(run);
  chain = result.then(() => undefined);
  return result;
}

/** A 401 signs out only when the token that got it is still the stored one. */
function refused(owner: DraftOwner, answer: DraftAnswer): boolean {
  if (answer.kind === 'unauthenticated') {
    if (storedSession()?.token === owner.token) signOut?.();
    return true;
  }
  if (answer.kind === 'forbidden') {
    clearTimer();
    set({ blocked: true, phase: 'idle' });
    return true;
  }
  return false;
}

function schedule(delay: number): void {
  clearTimer();
  timer = setTimeout(() => {
    timer = null;
    void save();
  }, delay);
}

async function load(owner: DraftOwner): Promise<void> {
  const answer = await enqueue(owner, (signal) => readDraft(owner.token, signal));
  if (!answer || refused(owner, answer)) return;
  if (answer.kind !== 'draft') {
    set({ known: true, version: answer.kind === 'none' ? null : state.version });
    if (state.dirty) schedule(0);
    return;
  }
  const draft = answer.draft;
  if (same(state.values, draft.fields)) {
    set({ known: true, version: draft.version, savedAt: draft.savedAt, dirty: false });
    set({ phase: 'saved' });
  } else if (isBlank(state.values)) {
    set({ known: true, version: draft.version, offer: { kind: 'recover', draft } });
  } else if (state.version === draft.version) {
    // Text typed on top of this very draft before the session ended: send it now.
    set({ known: true, dirty: true });
    schedule(0);
  } else {
    set({ known: true, version: draft.version, offer: { kind: 'conflict', draft } });
  }
}

/** Sends the text with the version it is based on. Never reports saved before a 200. */
async function save(keepalive = false): Promise<void> {
  const owner = session;
  const ready = !state.offer && !state.blocked && state.known && state.dirty;
  if (!owner || saving || paused || !ready || !current(owner, generation)) return;
  saving = true;
  const gen = generation;
  const { values, version } = state;
  set({ phase: 'saving' });
  const answer = await enqueue(owner, (signal) =>
    saveDraft(owner.token, version, values, signal, keepalive)
  );
  if (gen !== generation) return;
  saving = false;
  if (!answer) return;
  if (refused(owner, answer)) return void set({ phase: 'idle' });
  if (answer.kind === 'draft') {
    nullRetried = false;
    set({ version: answer.draft.version, savedAt: answer.draft.savedAt, phase: 'saved' });
    set({ dirty: !same(state.values, values) });
  } else if (answer.kind === 'conflict' && answer.currentVersion === null && !nullRetried) {
    // No live draft any more (expired or discarded elsewhere): start a new one once.
    nullRetried = true;
    set({ version: null, phase: 'idle' });
  } else if (answer.kind === 'conflict') {
    // Another tab or device saved since this text was read: show that draft and let the user pick.
    set({ known: false, phase: 'idle' });
    return load(owner);
  } else {
    return void set({ phase: 'failed' });
  }
  if (state.dirty && !timer) schedule(state.version === null ? 0 : AUTOSAVE_DELAY_MS);
}

/** Binds the store to the signed-in session (or none). Another identity starts from nothing. */
export function attachDraft(owner: DraftOwner | null, onSignedOut: () => void): void {
  signOut = onSignedOut;
  if (session && owner?.token === session.token && owner.merchantId === session.merchantId) {
    return;
  }
  controllers.forEach((controller) => controller.abort());
  clearTimer();
  generation += 1;
  saving = false;
  session = owner;
  if (!owner) return void set({ phase: 'idle', known: false });
  const identity = `${owner.merchantId}:${owner.userId}`;
  if (state.identity !== identity) state = Object.freeze({ ...EMPTY, identity });
  set({ known: false, offer: null, blocked: false, phase: 'idle' });
  void load(owner);
}

export function editDraft(values: DraftFields): void {
  set({ values, dirty: true });
  if (state.phase === 'saved') set({ phase: 'idle' });
  schedule(AUTOSAVE_DELAY_MS);
}

/** While a create is pending or uncertain the text is frozen and not autosaved. */
export function pauseDraft(frozen: boolean): void {
  paused = frozen;
  if (!frozen && state.dirty && !timer) schedule(AUTOSAVE_DELAY_MS);
}

/** Saves now instead of after the pause (leaving the page, hiding the tab). */
export function flushDraft(keepalive: boolean): void {
  if (!timer) return;
  clearTimer();
  void save(keepalive);
}

export function chooseDraft(choice: 'restore' | 'keep' | 'discard'): void {
  const offer = state.offer;
  const owner = session;
  if (!offer || !owner) return;
  if (choice === 'restore') {
    const { version, fields, savedAt } = offer.draft;
    set({ values: fields, version, savedAt, dirty: false, offer: null, phase: 'saved' });
  } else if (choice === 'keep') {
    set({ version: offer.draft.version, offer: null, dirty: true });
    schedule(0);
  } else {
    set({ offer: null, version: null, savedAt: null });
    void enqueue(owner, (signal) => discardDraft(owner.token, signal)).then((answer) => {
      if (answer) refused(owner, answer);
      if (state.dirty && !timer) schedule(0);
    });
  }
}

/** Forgets the text and every pending autosave; the next attach reads the server again. */
function forget(): void {
  clearTimer();
  generation += 1;
  saving = false;
  session = null;
  state = Object.freeze({ ...EMPTY, identity: state.identity });
  set({});
}

/**
 * The ticket was created by `owner` (AC-COM-08-10): forget the text and discard that session's
 * server draft after any save queued before it. Sent only while `owner` is still the stored session.
 */
export function discardSubmittedDraft(owner: DraftOwner): void {
  forget();
  const matches = () => {
    const stored = storedSession();
    return stored?.token === owner.token && stored.merchantId === owner.merchantId;
  };
  if (!matches()) return;
  chain = chain.then(async () => {
    if (!matches()) return;
    await discardDraft(owner.token, new AbortController().signal).catch(() => undefined);
  });
}

/** The form left the page. Signed in, the text is saved and forgotten; signed out, it is kept. */
export function leaveDraft(): void {
  if (session) forget();
}

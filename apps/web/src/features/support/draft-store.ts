import {
  discardDraft,
  readDraft,
  saveDraft,
  type DraftAnswer,
  type DraftFields,
} from './draft-api';
import {
  EMPTY,
  step,
  type DraftEffect,
  type DraftEvent,
  type DraftSnapshot,
} from './draft-machine';

export type { DraftOffer, DraftSnapshot } from './draft-machine';
export { AUTOSAVE_DELAY_MS } from './draft-machine';

/** The signed-in session: token and shop from AuthContext, user id for the text's owner. */
export interface DraftOwner {
  readonly token: string;
  readonly merchantId: string;
  readonly userId: string;
}

// Memory only, never browser storage (D8). The text outlives an AppShell remount and a sign-in
// of the same user in the same shop; every request and answer is bound to the session's token
// and shop and checked against the stored session before it is sent and when it returns.
// draft-machine.ts decides every transition; this module runs its timers and requests.
let state: DraftSnapshot = EMPTY;
let session: DraftOwner | null = null;
let generation = 0;
let chain: Promise<void> = Promise.resolve();
let timer: ReturnType<typeof setTimeout> | null = null;
let signOut: (() => void) | null = null;
/** This form instance's id, sent with every save and with the create (D8); new after a ticket. */
let writer = newWriter();
const controllers = new Set<AbortController>();
const listeners = new Set<() => void>();

export const getDraftSnapshot = (): DraftSnapshot => state;
export const getServerDraftSnapshot = (): DraftSnapshot => EMPTY;
export function subscribeDraft(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A UUID v4 from getRandomValues (randomUUID exists only on HTTPS and localhost). */
function newWriter(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const identityOf = (owner: DraftOwner) => `${owner.merchantId}:${owner.userId}`;

/**
 * The snapshot a form signed in as `merchant:user` may render (null: signed out, the kept text
 * stays visible and locked). The store switches owner only after the commit (attachDraft runs in
 * an effect), so another identity's text or offer is never returned, not even for one render (D8).
 */
export function ownedDraft(merchantId: string | null, userId: string | null): DraftSnapshot {
  if (!merchantId || !userId) return state;
  return state.identity === `${merchantId}:${userId}` ? state : EMPTY;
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

/** D8: `owner` is still the stored session (no other tab signed in since). The create uses it too. */
export const isStoredSession = (owner: Pick<DraftOwner, 'token' | 'merchantId'>) => {
  const now = storedSession();
  return now?.token === owner.token && now.merchantId === owner.merchantId;
};
/** A 401 signs out only when the token that got it is still the stored one (D8). */
export const isStoredToken = (token: string) => storedSession()?.token === token;
const stored = isStoredSession;
/** Still the attached session, still the stored one (no other tab signed in) and no reset since. */
const current = (owner: DraftOwner, gen: number) =>
  gen === generation && session === owner && stored(owner);

const clearTimer = () => {
  if (timer) clearTimeout(timer);
  timer = null;
};

function dispatch(event: DraftEvent): void {
  const [next, effects] = step(state, event);
  state = next;
  listeners.forEach((listener) => listener());
  effects.forEach(run);
}

/**
 * Draft requests run one at a time, so a discard always follows the save before it. A PUT is
 * never aborted: aborting only stops the browser waiting, not the server. The next request waits
 * for the PUT's answer (or its network failure); a reset only drops that answer. Each task sends
 * exactly one request, right after the stored session was checked. A PUT whose connection failed
 * and that lands after a DELETE is refused by the server's tombstone (D8, DRAFT_DISCARDED).
 */
function enqueue(
  owner: DraftOwner,
  task: (signal: AbortSignal) => Promise<DraftAnswer>,
  abortable = true
) {
  const gen = generation;
  const send = async (): Promise<DraftAnswer | null> => {
    if (!current(owner, gen)) return null;
    const controller = new AbortController();
    if (abortable) controllers.add(controller);
    try {
      const answer = await task(controller.signal);
      return current(owner, gen) ? answer : null;
    } catch {
      return null;
    } finally {
      controllers.delete(controller);
    }
  };
  const result = chain.then(send);
  chain = result.then(() => undefined);
  return result;
}

/**
 * Sends one request for the attached session and hands its answer to the machine unless the
 * session changed meanwhile. A 401 signs out only when the token that got it is still stored.
 */
function request(
  task: (token: string, signal: AbortSignal) => Promise<DraftAnswer>,
  event: (answer: DraftAnswer | null) => DraftEvent,
  abortable = true
): void {
  const owner = session;
  if (!owner) return;
  const gen = generation;
  void enqueue(owner, (signal) => task(owner.token, signal), abortable).then((answer) => {
    if (gen !== generation) return;
    dispatch(event(answer));
    if (answer?.kind === 'unauthenticated' && isStoredToken(owner.token)) signOut?.();
  });
}

function run(effect: DraftEffect): void {
  switch (effect.type) {
    case 'cancel':
      return clearTimer();
    case 'schedule':
      clearTimer();
      timer = setTimeout(() => {
        timer = null;
        dispatch({ type: 'tick' });
      }, effect.delay);
      return;
    case 'load':
      return request(readDraft, (answer) => ({ type: 'loaded', answer }));
    case 'save': {
      const { version, values, keepalive } = effect;
      const by = writer;
      return request(
        (token, signal) => saveDraft(token, version, values, by, signal, keepalive),
        (answer) => ({ type: 'saved', sent: values, answer }),
        false
      );
    }
    case 'discard':
      return request(
        (token, signal) => discardDraft(token, effect.version, signal),
        (answer) => ({ type: 'discarded', answer })
      );
    case 'forget':
      clearTimer();
      controllers.forEach((controller) => controller.abort());
      generation += 1;
      session = null;
  }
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
  session = owner;
  dispatch(owner ? { type: 'attach', identity: identityOf(owner) } : { type: 'detach' });
}

export const editDraft = (values: DraftFields) => dispatch({ type: 'edit', values });
/** While a create is pending or uncertain the text is frozen and not autosaved. */
export const pauseDraft = (frozen: boolean) => dispatch({ type: 'pause', frozen });
/** Saves now (leaving, hiding the page); after a PUT in flight, the latest text goes next. */
export const flushDraft = (keepalive: boolean) => dispatch({ type: 'flush', keepalive });
export const chooseDraft = (choice: 'restore' | 'keep' | 'discard') =>
  dispatch({ type: 'choose', choice });
/** The form is on the page again; a pending leave is cancelled. */
export const enterDraft = () => dispatch({ type: 'enter' });
/** The form left the page: the text is flushed and forgotten once the server holds it. */
export const leaveDraft = () => dispatch({ type: 'leave' });

/**
 * What the create sends about this form's draft (AC-COM-08-10, D8): the version the text is based
 * on (null: none, or another identity's form) and this form's writer id. The server discards the
 * draft in the transaction that creates the ticket; a newer draft another tab saved is kept.
 */
export function draftClaim(owner: DraftOwner): { version: number | null; writer: string } {
  const own = state.identity === identityOf(owner);
  return { version: own ? state.version : null, writer };
}

/**
 * `owner` sends a create of the text on screen (D8). Until it is proven not created, the text may
 * be a ticket whose draft the create discarded: a DRAFT_DISCARDED answer ends it, never re-saves it.
 * Kept in the store, not the form, so leaving and reopening the form still knows (round 8).
 */
export function draftCreating(owner: DraftOwner): void {
  if (state.identity === identityOf(owner)) dispatch({ type: 'creating' });
}

/** The create was answered 400/409 (or 401 before any uncertain send): nothing was created. */
export function draftNotCreated(owner: DraftOwner): void {
  if (state.identity === identityOf(owner)) dispatch({ type: 'not-created' });
}

/**
 * The ticket was created by `owner` (2xx): its draft is already discarded on the server, so only
 * the local text is cleared; no request is sent. The next form saves under a new writer id.
 */
export function draftSubmitted(owner: DraftOwner): void {
  writer = newWriter();
  dispatch({ type: 'submitted', identity: identityOf(owner) });
}

/** Test seam: a fresh store. */
export function resetDraftStore(): void {
  run({ type: 'forget' });
  chain = Promise.resolve();
  signOut = null;
  state = EMPTY;
  writer = newWriter();
}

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
import { rememberSubmitted, resetSubmittedGuard, wasSubmitted } from './submitted-guard';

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
const controllers = new Set<AbortController>();
/** PUT texts whose answer never arrived: the server may still apply them (D8, round 3). */
let unsettled: Array<{ identity: string; values: DraftFields }> = [];
const rechecks = new Set<ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();

export const getDraftSnapshot = (): DraftSnapshot => state;
export const getServerDraftSnapshot = (): DraftSnapshot => EMPTY;
export function subscribeDraft(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const identityOf = (owner: DraftOwner) => `${owner.merchantId}:${owner.userId}`;

/** The PUT texts of `identity` that may still land on the server; taken once. */
function takeUnsettled(identity: string): DraftFields[] {
  const mine = unsettled.filter((u) => u.identity === identity).map((u) => u.values);
  unsettled = unsettled.filter((u) => u.identity !== identity);
  return mine;
}

/**
 * A read that never offers a created ticket's text (AC-COM-08-10): such a draft was recreated by
 * a PUT that landed after the post-create DELETE, so it is deleted in the same queue slot and the
 * answer is "no draft". A refused DELETE answers as itself (failed, 401, 403): nothing is offered.
 */
async function readUnlessSubmitted(
  identity: string,
  token: string,
  signal: AbortSignal
): Promise<DraftAnswer> {
  const answer = await readDraft(token, signal);
  if (answer.kind !== 'draft' || !wasSubmitted(identity, answer.draft.fields)) return answer;
  const removed = await discardDraft(token, signal);
  return removed.kind === 'discarded' ? { kind: 'none' } : removed;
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

const stored = (owner: DraftOwner) => {
  const now = storedSession();
  return now?.token === owner.token && now.merchantId === owner.merchantId;
};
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
 * never aborted: aborting only stops the browser waiting, not the server, so a DELETE sent after
 * the abort could land first and the PUT recreate the draft. The next request waits for the
 * PUT's answer (or its network failure); a reset only drops that answer.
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
    if (answer?.kind === 'unauthenticated' && storedSession()?.token === owner.token) signOut?.();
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
    case 'load': {
      if (effect.discardFirst) {
        return request(discardDraft, (answer) => ({ type: 'preDiscarded', answer }));
      }
      const identity = session ? identityOf(session) : '';
      return request(
        (token, signal) => readUnlessSubmitted(identity, token, signal),
        (answer) => ({ type: 'loaded', answer })
      );
    }
    case 'save': {
      const { version, values, keepalive } = effect;
      const identity = session ? identityOf(session) : '';
      return request(
        async (token, signal) => {
          const answer = await saveDraft(token, version, values, signal, keepalive);
          // No answer (a lost connection or an off-contract reply): it may still be applied.
          if (answer.kind === 'failed') unsettled = [...unsettled, { identity, values }].slice(-10);
          return answer;
        },
        (answer) => ({ type: 'saved', sent: values, answer }),
        false
      );
    }
    case 'discard':
      return request(discardDraft, (answer) => ({ type: 'discarded', answer }));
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

/** Delay of the one follow-up read after a post-create DELETE that followed a lost PUT. */
export const SUBMIT_RECHECK_MS = 3000;

/**
 * The ticket was created by `owner` (AC-COM-08-10): forget the text and discard that session's
 * server draft once the PUT already sent has its answer (unsent saves are dropped). Sent only
 * while `owner` is the stored session; until a 204 confirms it, the next read for that user first
 * retries the discard. A PUT whose connection was lost may still land after the DELETE and
 * recreate the draft, so the ticket's text and those PUT texts are remembered (submitted-guard)
 * and never offered, and one follow-up read deletes such a draft. Returns the follow-up's cancel.
 */
export function discardSubmittedDraft(owner: DraftOwner): () => void {
  const identity = identityOf(owner);
  if (state.identity === identity) rememberSubmitted(identity, [state.values]);
  dispatch({ type: 'submitted', identity });
  let cancelled = false;
  let recheck: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    cancelled = true;
    if (recheck) rechecks.delete(recheck);
    if (recheck) clearTimeout(recheck);
  };
  chain = chain.then(async () => {
    // Taken here, after the PUT in flight at submit time has its answer.
    const lost = takeUnsettled(identity);
    rememberSubmitted(identity, lost);
    if (!stored(owner)) return;
    const answer = await discardDraft(owner.token, new AbortController().signal).catch(() => null);
    dispatch({ type: 'submitDiscarded', identity, answer });
    if (lost.length === 0 || cancelled) return;
    recheck = setTimeout(() => {
      if (recheck) rechecks.delete(recheck);
      chain = chain.then(async () => {
        if (cancelled || !stored(owner)) return;
        const signal = new AbortController().signal;
        await readUnlessSubmitted(identity, owner.token, signal).catch(() => null);
      });
    }, SUBMIT_RECHECK_MS);
    rechecks.add(recheck);
  });
  return cancel;
}

/** Test seam: a fresh store. */
export function resetDraftStore(): void {
  run({ type: 'forget' });
  rechecks.forEach(clearTimeout);
  rechecks.clear();
  unsettled = [];
  resetSubmittedGuard();
  chain = Promise.resolve();
  signOut = null;
  state = EMPTY;
}

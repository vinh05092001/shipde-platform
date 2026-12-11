import {
  readBrowserSession,
  isBrowserSessionStorageKey,
  sessionFetch as fetch,
} from '@/lib/session-transport';
const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const MERCHANT_KEY = 'shipde_merchant';

/** A signed-in session: AuthContext's stored token AND shop. Requests are bound to both (D22). */
export interface SessionOwner {
  readonly token: string;
  readonly merchantId: string;
}

/** The stored session, read from AuthContext's storage at this moment. */
export function storedOwner(): SessionOwner | null {
  if (typeof window === 'undefined') return null;
  try {
    const token = readBrowserSession(window.localStorage);
    const merchant: unknown = JSON.parse(window.localStorage.getItem(MERCHANT_KEY) ?? 'null');
    const id =
      typeof merchant === 'object' && merchant !== null && 'id' in merchant ? merchant.id : null;
    return token ? { token, merchantId: typeof id === 'string' ? id : '' } : null;
  } catch {
    return null;
  }
}

export const sameOwner = (a: SessionOwner | null, b: SessionOwner | null) =>
  a !== null && b !== null && a.token === b.token && a.merchantId === b.merchantId;

const merchantIdOf = (value: string | null | undefined): unknown => {
  try {
    const merchant: unknown = JSON.parse(value ?? 'null');
    return typeof merchant === 'object' && merchant !== null && 'id' in merchant
      ? merchant.id
      : null;
  } catch {
    return value;
  }
};

/**
 * Whether a `storage` event (another tab) carries an owner change: a cleared storage, a token that
 * differs, or a shop whose id differs between the event's old and new value. Judged on the event
 * itself, not on what is stored now, so a switch away and back (A, B, A) still counts (round 8).
 */
export function ownerChangeIn(event: Event): boolean {
  const { key, oldValue, newValue } = event as StorageEvent;
  if (key === null) return true;
  if (isBrowserSessionStorageKey(key)) return oldValue !== newValue;
  if (key === MERCHANT_KEY) return merchantIdOf(oldValue) !== merchantIdOf(newValue);
  return false;
}

// A per-tab owner epoch: bumped on every owner change another tab makes. It only grows, so an
// owner that was replaced and then restored is still told apart from one that never changed.
let epoch = 0;
let watching = false;
const bumpEpoch = (event: Event) => {
  if (ownerChangeIn(event)) epoch += 1;
};

/** The current owner epoch; the first call starts watching `storage` events (once per tab). */
export function ownerEpoch(): number {
  if (!watching && typeof window !== 'undefined') {
    watching = true;
    window.addEventListener('storage', bumpEpoch);
  }
  return epoch;
}

/**
 * Whether `owner` is still the stored session AND no owner change happened since `since` (an
 * `ownerEpoch()` taken while `owner` was stored): A, B, A from another tab is a change (D22).
 */
export const stillOwns = (owner: SessionOwner | null, since: number) =>
  ownerEpoch() === since && isStoredOwner(owner);

/**
 * Whether `owner` (token AND shop) is still the stored session. Another tab may have signed in, or
 * switched shop under the same token, since a screen mounted: a request must not start for a
 * replaced owner, and no answer for one is used, nor does its 401 log out (D22, review round 7).
 */
export const isStoredOwner = (owner: SessionOwner | null) => sameOwner(owner, storedOwner());

/** The owner a screen mounted for `token` belongs to: the stored session, or null if replaced. */
export function screenOwner(token: string): SessionOwner | null {
  const owner = storedOwner();
  return owner && owner.token === token ? owner : null;
}

/**
 * - `replaced`: the owner (token or shop) is no longer the stored one, or it changed at all
 *   since the request started (the owner epoch). `status` is null when no status line came:
 *   nothing was sent, or (`sent`) the request failed before its headers after an owner change,
 *   so it may have reached the API. Otherwise it is the status of an answer for a replaced
 *   session, whose body is never read.
 * - `expired`: a 401 while the owner is still stored; the caller drops the session.
 * - `answered`: any other answer for the still-stored owner.
 */
export interface SessionAnswer {
  outcome: 'replaced' | 'expired' | 'answered';
  status: number | null;
  body: unknown;
  headerCorrelation: string | null;
  /** Only on a `replaced` answer without a status line: the request went out before it failed. */
  sent?: true;
}

/**
 * The whole state machine at the status line (D22), for every (status, owner still stored?) pair:
 *
 * | owner stored at the status line | status    | step                                        |
 * | ------------------------------- | --------- | ------------------------------------------- |
 * | no                              | any       | `replaced` at once; the body is cancelled   |
 * | yes                             | 401       | read the body (its correlation id), `expired` |
 * | yes                             | any other | read the body (the answer itself), `answered` |
 *
 * "Stored" means stored with no owner change since the request started (the owner epoch): a switch
 * to another shop and back still counts. A `replaced` decision never waits for a body. While a body
 * is read, a swap of the stored token or shop (another tab signing in or out, even one undone before
 * this tab handles it) ends the read at once with `replaced` as well, so the only answer
 * whose body is awaited for its correlation id is a 401 for the owner that is still stored.
 * Callers that must act before an `answered` body arrives (a 403 lock) use `onStatus`.
 */
export type StatusLineStep =
  | { resolve: 'replaced' }
  | { readBody: true; then: 'expired' | 'answered' };

export function stepAtStatusLine(status: number, stored: boolean): StatusLineStep {
  if (!stored) return { resolve: 'replaced' };
  return { readBody: true, then: status === 401 ? 'expired' : 'answered' };
}

export interface SessionRequestInit {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT';
  body?: string;
  /** Extra request headers, such as an `Idempotency-Key` (FEAT-CLM-03 Slice B). */
  headers?: Record<string, string>;
  signal: AbortSignal;
  /** Runs when the status line arrives for a still-stored owner, before the body is read. */
  onStatus?: (status: number, headerCorrelation: string | null) => void;
}

const aborted = () => new DOMException('Aborted', 'AbortError');

type BodyRead = { replaced: true } | { replaced: false; body: unknown };

/**
 * Reads the JSON body, unless the stored token or shop is swapped first: then the read is cancelled and
 * `replaced` returns at once, even if the body never arrives. A body that fails or is not JSON
 * reads as null.
 */
function readBodyUnlessReplaced(
  response: Response,
  owner: SessionOwner,
  since: number
): Promise<BodyRead> {
  const reader = response.body?.getReader();
  if (!reader) return Promise.resolve({ replaced: false, body: null });
  return new Promise<BodyRead>((resolve) => {
    let done = false;
    const finish = (result: BodyRead) => {
      if (done) return;
      done = true;
      window.removeEventListener('storage', onStorage);
      resolve(result);
    };
    function onStorage(event: Event) {
      // The event's own old and new owner count, not only what is stored now: a switch to B and
      // back to A before this tab handles either event still ends the read (review round 8).
      if (!ownerChangeIn(event) && stillOwns(owner, since)) return;
      finish({ replaced: true });
      reader?.cancel().catch(() => {});
    }
    window.addEventListener('storage', onStorage);
    const pump = async () => {
      const decoder = new TextDecoder();
      let text = '';
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        text += decoder.decode(value, { stream: true });
      }
      return JSON.parse(text + decoder.decode()) as unknown;
    };
    pump().then(
      (body) => finish({ replaced: false, body }),
      () => finish({ replaced: false, body: null })
    );
  });
}

/**
 * The only way the claim policy feature talks to the API (D22). It sends nothing unless `owner`
 * is the stored session, and judges the answer by `stepAtStatusLine`, so no answer is used, and
 * no 401 logs out, for a session another tab replaced. Every outcome is judged by the owner epoch,
 * however the request ended: a network failure (fetch rejects before any headers) after an owner
 * change, even A→B→A, is `replaced` with `sent`, never a plain failure (review round 9). Other
 * network failures, and aborts by the caller, reject as `fetch` does.
 */
export async function sessionRequest(
  owner: SessionOwner | null,
  path: string,
  { method = 'GET', body, headers: extra, signal, onStatus }: SessionRequestInit
): Promise<SessionAnswer> {
  // Taken while `owner` is stored: any owner change after this, even one undone, is `replaced`.
  const since = ownerEpoch();
  if (!owner || !isStoredOwner(owner))
    return { outcome: 'replaced', status: null, body: null, headerCorrelation: null };
  const headers: Record<string, string> = {
    ...extra,
    Authorization: `Bearer ${owner.token}`,
    Accept: 'application/json',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method,
      cache: 'no-store',
      signal,
      headers,
      body,
    });
  } catch (error) {
    if (signal.aborted || stillOwns(owner, since)) throw error;
    return { outcome: 'replaced', status: null, body: null, headerCorrelation: null, sent: true };
  }
  const status = response.status;
  const headerCorrelation = response.headers.get('x-correlation-id') || null;
  const replaced: SessionAnswer = { outcome: 'replaced', status, body: null, headerCorrelation };
  const step = stepAtStatusLine(status, stillOwns(owner, since));
  if ('resolve' in step) {
    response.body?.cancel().catch(() => {});
    return replaced;
  }
  onStatus?.(status, headerCorrelation);
  const read = await readBodyUnlessReplaced(response, owner, since);
  if (signal.aborted) throw aborted();
  if (read.replaced || !stillOwns(owner, since)) return replaced;
  return { outcome: step.then, status, body: read.body, headerCorrelation };
}

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const TOKEN_KEY = 'shipde_token';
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
    const token = window.localStorage.getItem(TOKEN_KEY);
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
 * - `replaced`: the owner (token or shop) is no longer the stored one. `status` is null when nothing was sent;
 *   otherwise it is the status of an answer for a replaced session, whose body is never read.
 * - `expired`: a 401 while the owner is still stored; the caller drops the session.
 * - `answered`: any other answer for the still-stored owner.
 */
export interface SessionAnswer {
  outcome: 'replaced' | 'expired' | 'answered';
  status: number | null;
  body: unknown;
  headerCorrelation: string | null;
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
 * A `replaced` decision never waits for a body. While a body is read, a swap of the stored token or shop
 * (another tab signing in or out) ends the read at once with `replaced` as well, so the only answer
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
  method?: 'GET' | 'POST';
  body?: string;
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
function readBodyUnlessReplaced(response: Response, owner: SessionOwner): Promise<BodyRead> {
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
      const { key } = event as StorageEvent;
      if ((key !== null && key !== TOKEN_KEY && key !== MERCHANT_KEY) || isStoredOwner(owner))
        return;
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
 * no 401 logs out, for a session another tab replaced. Network failures and aborts reject as
 * `fetch` does.
 */
export async function sessionRequest(
  owner: SessionOwner | null,
  path: string,
  { method = 'GET', body, signal, onStatus }: SessionRequestInit
): Promise<SessionAnswer> {
  if (!owner || !isStoredOwner(owner))
    return { outcome: 'replaced', status: null, body: null, headerCorrelation: null };
  const headers: Record<string, string> = {
    Authorization: `Bearer ${owner.token}`,
    Accept: 'application/json',
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${API_BASE}${path}`, {
    method,
    cache: 'no-store',
    signal,
    headers,
    body,
  });
  const status = response.status;
  const headerCorrelation = response.headers.get('x-correlation-id') || null;
  const replaced: SessionAnswer = { outcome: 'replaced', status, body: null, headerCorrelation };
  const step = stepAtStatusLine(status, isStoredOwner(owner));
  if ('resolve' in step) {
    response.body?.cancel().catch(() => {});
    return replaced;
  }
  onStatus?.(status, headerCorrelation);
  const read = await readBodyUnlessReplaced(response, owner);
  if (signal.aborted) throw aborted();
  if (read.replaced || !isStoredOwner(owner)) return replaced;
  return { outcome: step.then, status, body: read.body, headerCorrelation };
}

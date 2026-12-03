const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const TOKEN_KEY = 'shipde_token';

/**
 * Whether `token` is still the stored session. Another tab may have signed in since this screen
 * mounted: a request must not start with a replaced token, and a 401 for one must not log out (D22).
 */
export function isStoredToken(token: string): boolean {
  return typeof window !== 'undefined' && window.localStorage.getItem(TOKEN_KEY) === token;
}

/**
 * - `replaced`: the token is no longer the stored one. `status` is null when nothing was sent;
 *   otherwise it is the status of an answer for a replaced session, whose body is never read.
 * - `expired`: a 401 while the token is still stored; the caller drops the session.
 * - `answered`: any other answer for the still-stored token.
 */
export interface SessionAnswer {
  outcome: 'replaced' | 'expired' | 'answered';
  status: number | null;
  body: unknown;
  headerCorrelation: string | null;
}

/**
 * The whole state machine at the status line (D22), for every (status, token still stored?) pair:
 *
 * | token stored at the status line | status    | step                                        |
 * | ------------------------------- | --------- | ------------------------------------------- |
 * | no                              | any       | `replaced` at once; the body is cancelled   |
 * | yes                             | 401       | read the body (its correlation id), `expired` |
 * | yes                             | any other | read the body (the answer itself), `answered` |
 *
 * A `replaced` decision never waits for a body. While a body is read, a swap of the stored token
 * (another tab signing in or out) ends the read at once with `replaced` as well, so the only answer
 * whose body is awaited for its correlation id is a 401 for the token that is still stored.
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
  /** Runs when the status line arrives for a still-stored token, before the body is read. */
  onStatus?: (status: number, headerCorrelation: string | null) => void;
}

const aborted = () => new DOMException('Aborted', 'AbortError');

type BodyRead = { replaced: true } | { replaced: false; body: unknown };

/**
 * Reads the JSON body, unless the stored token is swapped first: then the read is cancelled and
 * `replaced` returns at once, even if the body never arrives. A body that fails or is not JSON
 * reads as null.
 */
function readBodyUnlessReplaced(response: Response, token: string): Promise<BodyRead> {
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
      if ((key !== null && key !== TOKEN_KEY) || isStoredToken(token)) return;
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
 * The only way the claim policy feature talks to the API (D22). It sends nothing unless `token`
 * is the stored session, and judges the answer by `stepAtStatusLine`, so no answer is used, and
 * no 401 logs out, for a session another tab replaced. Network failures and aborts reject as
 * `fetch` does.
 */
export async function sessionRequest(
  token: string,
  path: string,
  { method = 'GET', body, signal, onStatus }: SessionRequestInit
): Promise<SessionAnswer> {
  if (!isStoredToken(token))
    return { outcome: 'replaced', status: null, body: null, headerCorrelation: null };
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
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
  const step = stepAtStatusLine(status, isStoredToken(token));
  if ('resolve' in step) {
    response.body?.cancel().catch(() => {});
    return replaced;
  }
  onStatus?.(status, headerCorrelation);
  const read = await readBodyUnlessReplaced(response, token);
  if (signal.aborted) throw aborted();
  if (read.replaced || !isStoredToken(token)) return replaced;
  return { outcome: step.then, status, body: read.body, headerCorrelation };
}

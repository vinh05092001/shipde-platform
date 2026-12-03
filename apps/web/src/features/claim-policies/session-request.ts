const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

/**
 * Whether `token` is still the stored session. Another tab may have signed in since this screen
 * mounted: a request must not start with a replaced token, and a 401 for one must not log out (D22).
 */
export function isStoredToken(token: string): boolean {
  return typeof window !== 'undefined' && window.localStorage.getItem('shipde_token') === token;
}

/**
 * - `replaced`: the token is no longer the stored one. `status` is null when nothing was sent;
 *   otherwise the answer arrived for a replaced session and only its correlation id may be used.
 * - `expired`: a 401 while the token is still stored; the caller drops the session.
 * - `answered`: any other answer for the still-stored token.
 */
export interface SessionAnswer {
  outcome: 'replaced' | 'expired' | 'answered';
  status: number | null;
  body: unknown;
  headerCorrelation: string | null;
}

export interface SessionRequestInit {
  method?: 'GET' | 'POST';
  body?: string;
  signal: AbortSignal;
  /** Runs when the status line arrives for a still-stored token, before the body is read. */
  onStatus?: (status: number, headerCorrelation: string | null) => void;
}

const aborted = () => new DOMException('Aborted', 'AbortError');

/**
 * The only way the claim policy feature talks to the API (D22). It sends nothing unless `token`
 * is the stored session, and re-checks that when the status line and again when the body arrive,
 * so no answer is used, and no 401 logs out, for a session another tab replaced. Network failures
 * and aborts reject as `fetch` does.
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
  const ownedAtStatus = isStoredToken(token);
  if (ownedAtStatus) onStatus?.(status, headerCorrelation);
  const parsed: unknown = await response.json().catch(() => null);
  if (signal.aborted) throw aborted();
  if (!ownedAtStatus || !isStoredToken(token))
    return { outcome: 'replaced', status, body: parsed, headerCorrelation };
  return {
    outcome: status === 401 ? 'expired' : 'answered',
    status,
    body: parsed,
    headerCorrelation,
  };
}

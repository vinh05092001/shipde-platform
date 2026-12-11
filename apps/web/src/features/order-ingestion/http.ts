import { sessionFetch as fetch } from '@/lib/session-transport';
export const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
/** A 100-row batch is one database transaction; this leaves it room before the screen gives up. */
export const CLIENT_TIMEOUT_MS = 60_000;

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export type Json = Record<string, unknown>;
export const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

/** The answer's meta.correlation_id when safe, else the x-correlation-id header, else null. */
export function correlationOf(body: unknown, res: Response | null): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta.correlation_id : null;
  if (typeof meta === 'string' && SAFE_ID.test(meta)) return meta;
  const header = res?.headers.get('x-correlation-id') ?? null;
  return header && SAFE_ID.test(header) ? header : null;
}

export const safeCorrelation = (v: unknown): v is string =>
  typeof v === 'string' && SAFE_ID.test(v);

/**
 * One JSON call with the session token. A 401 calls onExpired from the status line alone. A network
 * failure or timeout resolves to status 0; an abort by the caller is rethrown.
 */
export async function callApi(
  path: string,
  init: { token: string; method: 'GET' | 'POST'; body?: unknown },
  onExpired: () => void,
  signal: AbortSignal
): Promise<{ status: number; body: unknown; res: Response | null }> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: init.method,
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${init.token}`,
        ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.any([signal, AbortSignal.timeout(CLIENT_TIMEOUT_MS)]),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    return { status: 0, body: null, res: null };
  }
  if (res.status === 401) onExpired();
  const body: unknown = await res.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  return { status: res.status, body, res };
}

import { sessionFetch as fetch } from '@/lib/session-transport';
import type { CarrierFallbackItem, CarrierFallbackPlan } from '@shipde/contracts';
import { CAPABILITY_LABEL } from './labels';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Every failure is a kind plus a correlation ID; server text is never rendered. */
export type FallbackFailure = {
  kind: 'forbidden' | 'expired' | 'not_found' | 'unavailable' | 'error';
  correlationId: string | null;
};

export type FallbackResult =
  | { ok: true; plan: CarrierFallbackPlan; correlationId: string }
  | ({ ok: false } & FallbackFailure);

const CAPABILITIES = Object.keys(CAPABILITY_LABEL);
const EVIDENCE = ['VERIFIED_OFFICIAL', 'PARTNER_CONFIRMATION_REQUIRED', 'UNVERIFIED'];
// openapi CarrierFallbackItem: UNSUPPORTED comes from evidence, UNAVAILABLE from the account.
const UNSUPPORTED_REASONS = ['PARTNER_CONFIRMATION_REQUIRED', 'UNVERIFIED'];
const UNAVAILABLE_REASONS = [
  'ACCOUNT_NOT_VERIFIED',
  'TEMPORARILY_UNAVAILABLE',
  'ACCOUNT_INACTIVE',
  'OBSERVE_ONLY',
];

const isObject = (v: unknown): v is Record<string, unknown> =>
  Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const oneOf = (v: unknown, values: readonly string[]) =>
  typeof v === 'string' && values.includes(v);
const exactKeys = (v: Record<string, unknown>, keys: string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

/** A real calendar date: Date.parse would accept 2026-02-30 and roll it over. */
function isDate(v: unknown) {
  const m = typeof v === 'string' ? DATE.exec(v) : null;
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

/** Closed schema plus the contract's pairing: API only when API_READY, a reason otherwise. */
function isItem(v: unknown): v is CarrierFallbackItem {
  if (!isObject(v) || !exactKeys(v, ['capability', 'evidence', 'state', 'channel', 'reason']))
    return false;
  if (!oneOf(v.capability, CAPABILITIES) || !oneOf(v.evidence, EVIDENCE)) return false;
  const fallback = v.capability === 'SETTLEMENT' ? 'FILE' : 'MANUAL';
  if (v.state === 'API_READY') return v.channel === 'API' && v.reason === null;
  if (v.channel !== fallback) return false;
  if (v.state === 'UNSUPPORTED') return oneOf(v.reason, UNSUPPORTED_REASONS);
  return v.state === 'UNAVAILABLE' && oneOf(v.reason, UNAVAILABLE_REASONS);
}

function isPlan(v: unknown, accountId: string): v is CarrierFallbackPlan {
  if (!isObject(v)) return false;
  const keys = ['account_id', 'carrier_code', 'account_status', 'evidence_date', 'capabilities'];
  if (!exactKeys(v, keys) || !Array.isArray(v.capabilities)) return false;
  const seen = new Set(v.capabilities.map((i) => (isObject(i) ? i.capability : null)));
  return (
    typeof v.account_id === 'string' &&
    v.account_id.toLowerCase() === accountId.toLowerCase() &&
    oneOf(v.carrier_code, ['GHN', 'GHTK', 'VIETTEL_POST', 'JT']) &&
    typeof v.account_status === 'string' &&
    isDate(v.evidence_date) &&
    v.capabilities.length > 0 &&
    seen.size === v.capabilities.length &&
    v.capabilities.every(isItem)
  );
}

function correlationOf(res: Response, body: unknown): string | null {
  const meta = isObject(body) ? body.meta : null;
  const fromBody = isObject(meta) ? meta.correlation_id : null;
  const id = typeof fromBody === 'string' ? fromBody : res.headers.get('x-correlation-id');
  return id && SAFE_ID.test(id) ? id : null;
}

function failureKind(status: number): FallbackFailure['kind'] {
  if (status === 401) return 'expired';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 503) return 'unavailable';
  return 'error';
}

/** Decodes a getCarrierAccountFallback answer; only an exact, well-formed 200 is data. */
export function decodeFallback(res: Response, body: unknown, accountId: string): FallbackResult {
  const correlationId = correlationOf(res, body);
  if (!res.ok) return { ok: false, kind: failureKind(res.status), correlationId };
  if (
    res.status !== 200 ||
    !isObject(body) ||
    !exactKeys(body, ['success', 'data', 'meta']) ||
    body.success !== true ||
    !isObject(body.meta) ||
    !exactKeys(body.meta, ['correlation_id']) ||
    typeof body.meta.correlation_id !== 'string' ||
    !correlationId ||
    !isPlan(body.data, accountId)
  )
    return { ok: false, kind: 'error', correlationId };
  return { ok: true, plan: body.data, correlationId };
}

/**
 * Read-only GET of one account's fallback plan. `onStatus` runs as soon as the status line
 * arrives, before the body, with the header correlation ID, so a 403 locks with its lookup code
 * even if the caller aborts. Aborting `signal` never cuts the body read of a 403: that read
 * finishes and its result (with the body correlation ID) is still returned, so a lock can keep
 * the code. Every other answer read after an abort returns null.
 */
export async function getFallback(
  token: string | null,
  accountId: string,
  signal: AbortSignal,
  onStatus: (status: number, headerCorrelationId: string | null) => void
): Promise<FallbackResult | null> {
  if (signal.aborted) return null;
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const transport = new AbortController();
  let status = 0;
  const follow = () => {
    if (status !== 403) transport.abort();
  };
  signal.addEventListener('abort', follow, { once: true });
  try {
    let res: Response;
    try {
      res = await fetch(`${API_BASE}/api/v1/carrier-accounts/${accountId}/fallback`, {
        headers,
        cache: 'no-store',
        signal: transport.signal,
      });
    } catch {
      return signal.aborted ? null : { ok: false, kind: 'error', correlationId: null };
    }
    status = res.status;
    onStatus(res.status, correlationOf(res, null));
    const body: unknown = await res.json().catch(() => null);
    if (signal.aborted && status !== 403) return null;
    return decodeFallback(res, body, accountId);
  } finally {
    signal.removeEventListener('abort', follow);
  }
}

import { sessionFetch as fetch } from '@/lib/session-transport';
import type { StatementWaybillMatch } from '@shipde/contracts';
import { isDateTime } from '../shipment-drafts/date-time';

export const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const CLIENT_TIMEOUT_MS = 60_000;

export type MatchStatus = keyof StatementWaybillMatch['counts'];
export const MATCH_STATUSES: readonly MatchStatus[] = ['MATCHED', 'NO_MATCH', 'AMBIGUOUS'];

/**
 * How a run failed (D18). `unknown` covers no answer, a 5xx, a 400 and any off-contract answer:
 * the match may have run, and only a resend (idempotent, D15) shows what was stored.
 */
export type MatchFailure =
  | 'expired'
  | 'forbidden'
  | 'not_found'
  | 'not_staged'
  | 'busy'
  | 'unknown';

/** Carries a kind and a lookup code only; server text is never shown. */
export class MatchError extends Error {
  constructor(
    readonly kind: MatchFailure,
    readonly correlationId: string | null
  ) {
    super(kind);
    this.name = 'MatchError';
  }
}

export interface MatchOutcome {
  match: StatementWaybillMatch;
  /** True on 201 (this request ran the match), false on 200 (the stored result). */
  created: boolean;
  correlationId: string | null;
}

type Json = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const MATCH_KEYS = [
  'import_id',
  'carrier_account_id',
  'normalization_version',
  'line_count',
  'counts',
  'matched_by',
  'matched_at',
];
export const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
export const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const isCount = (v: unknown, min: number): v is number =>
  Number.isSafeInteger(v) && (v as number) >= min;

/** StatementWaybillMatchResponse, closed, for exactly the import that was sent (D16). */
export function decodeMatch(body: unknown, importId: string): StatementWaybillMatch | null {
  if (!hasExactly(body, ['data', 'meta']) || !hasExactly(body.meta, ['correlation_id']))
    return null;
  if (typeof body.meta.correlation_id !== 'string') return null;
  const d = body.data;
  if (!hasExactly(d, MATCH_KEYS) || !hasExactly(d.counts, MATCH_STATUSES)) return null;
  const counts = d.counts;
  if (!MATCH_STATUSES.every((s) => isCount(counts[s], 0))) return null;
  const sum = MATCH_STATUSES.reduce((total, s) => total + (counts[s] as number), 0);
  const valid =
    isUuid(d.import_id) &&
    d.import_id.toLowerCase() === importId.toLowerCase() &&
    isUuid(d.carrier_account_id) &&
    isCount(d.normalization_version, 1) &&
    isCount(d.line_count, 1) &&
    sum === d.line_count &&
    isUuid(d.matched_by) &&
    isDateTime(d.matched_at);
  return valid ? (d as unknown as StatementWaybillMatch) : null;
}

/** The lookup code of an answer: its meta correlation id, else the response header (D18). */
export function correlationOf(body: unknown, res: Response): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta.correlation_id : null;
  if (typeof meta === 'string' && SAFE_ID.test(meta)) return meta;
  const header = res.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

/** The failure kind of a non-success answer: its status, and the 409's error code (D18). */
export function failureOf(status: number, body: unknown, cid: string | null): MatchError {
  const code = isRecord(body) && isRecord(body.error) ? body.error.code : null;
  if (status === 401) return new MatchError('expired', cid);
  if (status === 403) return new MatchError('forbidden', cid);
  if (status === 404) return new MatchError('not_found', cid);
  if (status === 409 && code === 'IMPORT_NOT_STAGED') return new MatchError('not_staged', cid);
  if (status === 409 && code === 'CONFLICT') return new MatchError('busy', cid);
  return new MatchError('unknown', cid);
}

/**
 * POST matchCarrierStatementWaybills with no body. `onStatus` sees the status line before the body
 * is read, so a 401 signs out even if the body is slow or broken. An abort is rethrown.
 */
export async function runStatementMatch(
  token: string,
  importId: string,
  onStatus: (status: number) => void,
  signal: AbortSignal
): Promise<MatchOutcome> {
  let res: Response;
  try {
    res = await fetch(
      `${API_BASE}/api/v1/carrier-statements/imports/${encodeURIComponent(importId)}/waybill-matches`,
      {
        method: 'POST',
        cache: 'no-store',
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
        signal: AbortSignal.any([signal, AbortSignal.timeout(CLIENT_TIMEOUT_MS)]),
      }
    );
  } catch (error) {
    if (signal.aborted) throw error;
    throw new MatchError('unknown', null);
  }
  onStatus(res.status);
  const body: unknown = await res.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const cid = correlationOf(body, res);
  const ok = res.status === 200 || res.status === 201;
  const match = ok ? decodeMatch(body, importId) : null;
  if (!match) throw ok ? new MatchError('unknown', cid) : failureOf(res.status, body, cid);
  return { match, created: res.status === 201, correlationId: cid };
}

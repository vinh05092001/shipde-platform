import { sessionFetch as fetch } from '@/lib/session-transport';
import type { WeightCheck, WeightFinding } from '@shipde/contracts';
import { isDateTime } from '../shipment-drafts/date-time';
import { correlationOf, failureOf, MatchError } from '../waybill-matching/api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const CLIENT_TIMEOUT_MS = 60_000;
/** The A1 response lists at most this many WEIGHT_SUSPECTED findings (FEAT-AUD-04 D8). */
export const FINDING_LIST = 100;

export type WeightOutcome = keyof WeightCheck['counts'];
export const WEIGHT_OUTCOMES: readonly WeightOutcome[] = [
  'WEIGHT_SUSPECTED',
  'WITHIN_DECLARED',
  'NO_SHIPMENT',
  'UNVERIFIABLE',
];

/**
 * The failure kinds and their mapping are the FEAT-MAT-01 ones (D12): both routes answer through
 * the FEAT-IMP-04 canonical filter with the same statuses and 409 codes.
 */
export { MatchError as WeightCheckError };
export type { MatchFailure as WeightCheckFailure } from '../waybill-matching/api';

export interface WeightCheckOutcome {
  check: WeightCheck;
  /** True on 201 (this request ran the check), false on 200 (the stored result, D7). */
  created: boolean;
  correlationId: string | null;
}

type Json = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHECK_KEYS = [
  'import_id',
  'carrier_account_id',
  'line_count',
  'counts',
  'findings',
  'findings_truncated',
  'checked_by',
  'checked_at',
];
const FINDING_KEYS = [
  'row_number',
  'waybill',
  'shipment_id',
  'outcome',
  'carrier_weight_g',
  'declared_weight_g',
  'excess_weight_g',
];
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const isCount = (v: unknown, min: number): v is number =>
  Number.isSafeInteger(v) && (v as number) >= min;

/** One listed finding: suspected only, and the excess is exactly carrier minus declared (D11). */
function isFinding(v: unknown): v is WeightFinding {
  if (!hasExactly(v, FINDING_KEYS)) return false;
  return (
    isCount(v.row_number, 1) &&
    typeof v.waybill === 'string' &&
    v.waybill.length > 0 &&
    isUuid(v.shipment_id) &&
    v.outcome === 'WEIGHT_SUSPECTED' &&
    isCount(v.carrier_weight_g, 0) &&
    isCount(v.declared_weight_g, 1) &&
    isCount(v.excess_weight_g, 1) &&
    v.excess_weight_g === v.carrier_weight_g - v.declared_weight_g
  );
}

/** The listed findings agree with the suspected count and the truncation flag (D8, D11). */
function listAgrees(findings: WeightFinding[], suspected: number, truncated: unknown): boolean {
  if (typeof truncated !== 'boolean') return false;
  if (truncated !== suspected > FINDING_LIST) return false;
  if (findings.length !== Math.min(suspected, FINDING_LIST)) return false;
  return findings.every((f, i) => i === 0 || f.row_number > findings[i - 1].row_number);
}

/** WeightCheckResponse, closed, for exactly the import that was sent (D11). */
export function decodeWeightCheck(body: unknown, importId: string): WeightCheck | null {
  if (!hasExactly(body, ['data', 'meta']) || !hasExactly(body.meta, ['correlation_id']))
    return null;
  if (typeof body.meta.correlation_id !== 'string') return null;
  const d = body.data;
  if (!hasExactly(d, CHECK_KEYS) || !hasExactly(d.counts, WEIGHT_OUTCOMES)) return null;
  const counts = d.counts;
  if (!WEIGHT_OUTCOMES.every((o) => isCount(counts[o], 0))) return null;
  const sum = WEIGHT_OUTCOMES.reduce((total, o) => total + (counts[o] as number), 0);
  const findings = d.findings;
  if (!Array.isArray(findings) || !findings.every(isFinding)) return null;
  const valid =
    isUuid(d.import_id) &&
    d.import_id.toLowerCase() === importId.toLowerCase() &&
    isUuid(d.carrier_account_id) &&
    isCount(d.line_count, 1) &&
    sum === d.line_count &&
    listAgrees(findings, counts.WEIGHT_SUSPECTED as number, d.findings_truncated) &&
    isUuid(d.checked_by) &&
    isDateTime(d.checked_at);
  return valid ? (d as unknown as WeightCheck) : null;
}

/**
 * POST checkCarrierStatementWeight with no body (D10). `onStatus` sees the status line before the
 * body is read, so a 401 signs out even if the body is slow or broken. An abort is rethrown.
 */
export async function runWeightCheck(
  token: string,
  importId: string,
  onStatus: (status: number) => void,
  signal: AbortSignal
): Promise<WeightCheckOutcome> {
  let res: Response;
  try {
    res = await fetch(
      `${API_BASE}/api/v1/carrier-statements/imports/${encodeURIComponent(importId)}/weight-findings`,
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
  const check = ok ? decodeWeightCheck(body, importId) : null;
  if (!check) throw ok ? new MatchError('unknown', cid) : failureOf(res.status, body, cid);
  return { check, created: res.status === 201, correlationId: cid };
}

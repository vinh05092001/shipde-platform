import { sessionFetch as fetch } from '@/lib/session-transport';
import type { LateDeliveryCheck, LateDeliveryFinding } from '@shipde/contracts';
import { isDateTime, parseDateTime } from '../shipment-drafts/date-time';
import { correlationOf, failureOf, MatchError } from '../waybill-matching/api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const CLIENT_TIMEOUT_MS = 60_000;
/** The server lists at most this many LATE_SUSPECTED findings (A1 D8). */
export const FINDING_LIST = 100;
export const MAX_REFERENCE_HOURS = 720;

export type LateOutcome = keyof LateDeliveryCheck['counts'];
export const LATE_OUTCOMES: readonly LateOutcome[] = [
  'LATE_SUSPECTED',
  'ON_TIME',
  'NOT_DELIVERED',
  'NO_SHIPMENT',
  'UNVERIFIABLE',
];
const UNVERIFIED = ['DELIVERY_POLICY', 'DELAY_CAUSE'];

export interface LateCheckOutcome {
  check: LateDeliveryCheck;
  /** True on 201 (this request ran the check), false on 200 (the stored result). */
  created: boolean;
  correlationId: string | null;
}

/**
 * D12: the reference as typed, or null. Only 1–720 whole hours in ASCII digits without a leading
 * zero, so the field and the server (A1 D2) accept exactly the same text.
 */
export function parseReferenceHours(text: string): number | null {
  if (!/^[1-9][0-9]{0,2}$/.test(text)) return null;
  const hours = Number(text);
  return hours <= MAX_REFERENCE_HOURS ? hours : null;
}

type Json = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHECK_KEYS = [
  'import_id',
  'carrier_account_id',
  'reference_hours',
  'evidence_level',
  'unverified_evidence',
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
  'evidence_level',
  'picked_up_at',
  'delivered_at',
  'transit_minutes',
  'over_minutes',
  'delivery_attempts',
];
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const isCount = (v: unknown, min: number): v is number =>
  Number.isSafeInteger(v) && (v as number) >= min;

/** One listed candidate whose stored arithmetic holds for the reference sent (D13, A1 D5). */
function isFinding(f: unknown, reference: number, afterRow: number): f is LateDeliveryFinding {
  if (!hasExactly(f, FINDING_KEYS)) return false;
  const picked = parseDateTime(f.picked_up_at);
  const delivered = parseDateTime(f.delivered_at);
  return (
    isCount(f.row_number, afterRow + 1) &&
    typeof f.waybill === 'string' &&
    f.waybill.length > 0 &&
    isUuid(f.shipment_id) &&
    f.outcome === 'LATE_SUSPECTED' &&
    f.evidence_level === 'SUSPECTED' &&
    picked !== null &&
    delivered !== null &&
    delivered >= picked &&
    f.transit_minutes === Math.floor((delivered - picked) / 60_000) &&
    isCount(f.over_minutes, 1) &&
    f.over_minutes === f.transit_minutes - reference * 60 &&
    isCount(f.delivery_attempts, 0)
  );
}

/** LateDeliveryCheckResponse, closed, for exactly the import and reference sent (D13). */
export function decodeLateCheck(
  body: unknown,
  importId: string,
  reference: number
): LateDeliveryCheck | null {
  if (!hasExactly(body, ['data', 'meta']) || !hasExactly(body.meta, ['correlation_id']))
    return null;
  if (typeof body.meta.correlation_id !== 'string') return null;
  const d = body.data;
  if (!hasExactly(d, CHECK_KEYS) || !hasExactly(d.counts, LATE_OUTCOMES)) return null;
  const counts = d.counts;
  if (!LATE_OUTCOMES.every((o) => isCount(counts[o], 0))) return null;
  const sum = LATE_OUTCOMES.reduce((total, o) => total + (counts[o] as number), 0);
  const late = counts.LATE_SUSPECTED as number;
  const unverified = d.unverified_evidence;
  const findings = d.findings;
  if (!Array.isArray(unverified) || !Array.isArray(findings)) return null;
  let row = 0;
  for (const f of findings) {
    if (!isFinding(f, reference, row)) return null;
    row = f.row_number;
  }
  const valid =
    isUuid(d.import_id) &&
    d.import_id.toLowerCase() === importId.toLowerCase() &&
    isUuid(d.carrier_account_id) &&
    d.reference_hours === reference &&
    d.evidence_level === 'SUSPECTED' &&
    unverified.length === UNVERIFIED.length &&
    UNVERIFIED.every((e) => unverified.includes(e)) &&
    isCount(d.line_count, 1) &&
    sum === d.line_count &&
    findings.length === Math.min(late, FINDING_LIST) &&
    d.findings_truncated === late > FINDING_LIST &&
    isUuid(d.checked_by) &&
    isDateTime(d.checked_at);
  return valid ? (d as unknown as LateDeliveryCheck) : null;
}

/**
 * POST checkCarrierStatementLateDelivery with only `reference_hours` and no body (D12). `onStatus`
 * sees the status line before the body is read, so a 401 signs out even if the body is slow or
 * broken. Failures reuse the waybill-match kinds (D15); an abort is rethrown.
 */
export async function runLateCheck(
  token: string,
  importId: string,
  reference: number,
  onStatus: (status: number) => void,
  signal: AbortSignal
): Promise<LateCheckOutcome> {
  const url = `${API_BASE}/api/v1/carrier-statements/imports/${encodeURIComponent(importId)}/late-delivery-findings?reference_hours=${reference}`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      cache: 'no-store',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(CLIENT_TIMEOUT_MS)]),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new MatchError('unknown', null);
  }
  onStatus(res.status);
  const body: unknown = await res.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const cid = correlationOf(body, res);
  const ok = res.status === 200 || res.status === 201;
  const check = ok ? decodeLateCheck(body, importId, reference) : null;
  if (!check) throw ok ? new MatchError('unknown', cid) : failureOf(res.status, body, cid);
  return { check, created: res.status === 201, correlationId: cid };
}

import { sessionFetch as fetch } from '@/lib/session-transport';
import type { AuditFinding, ShipmentFindings } from '@shipde/contracts';
import { isTimestamp } from '@/features/tracking/timestamp';
import { CARRIERS, storedSessionToken } from '@/features/tracking/tracking-api';

export { storedSessionToken };

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const RULE_CODES = [
  'D1_WEIGHT',
  'D2_FREIGHT',
  'D3_SURCHARGE',
  'D4_DUPLICATE',
  'D5_COD_MISMATCH',
  'D6_OVERDUE_COD',
  'D7_MISSING',
] as const;
export const FINDING_STATUSES = [
  'OPEN',
  'CONFIRMED',
  'DISPUTED',
  'WAIVED',
  'CARRIED_FORWARD',
  'RESOLVED',
] as const;
const METRICS = ['WEIGHT_G', 'FEE_VND', 'COD_VND', 'STATEMENT_ROW'] as const;
/** A1 lists at most this many findings (`maxItems: 200`); `finding_count` is the true total. */
const MAX_FINDINGS = 200;

export type FindingsFailureKind =
  /** 401: the session that asked is no longer valid. */
  | 'session'
  /** The stored session changed (another tab signed in or out): the answer is not shown. */
  | 'session_changed'
  | 'forbidden'
  /** 404: unknown, foreign, out-of-scope or malformed shipment id (indistinguishable by design). */
  | 'not_found'
  /** Network, 5xx, any other status or an answer outside the published contract. */
  | 'unavailable';

export class FindingsError extends Error {
  constructor(
    readonly kind: FindingsFailureKind,
    readonly correlationId: string | null = null
  ) {
    super(kind);
    this.name = 'FindingsError';
  }
}

export interface FindingsRead {
  findings: ShipmentFindings;
  correlationId: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const oneOf = (list: readonly string[], v: unknown): v is string =>
  typeof v === 'string' && list.includes(v);
/** The object has exactly these keys: the A1 schemas are closed (additionalProperties: false). */
const hasKeys = (v: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(v).length === keys.length && keys.every((key) => Object.hasOwn(v, key));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
/** A figure: null or a safe integer ≥ 0 (D5 of A1: never rounded). */
const isFigure = (v: unknown) => v === null || (Number.isSafeInteger(v) && (v as number) >= 0);

function isStatementRow(v: unknown) {
  if (v === null) return true;
  return (
    isRecord(v) &&
    hasKeys(v, ['statement_id', 'line_number', 'fee_type']) &&
    isUuid(v.statement_id) &&
    Number.isSafeInteger(v.line_number) &&
    typeof v.fee_type === 'string'
  );
}

function isEvidence(v: unknown) {
  if (!isRecord(v)) return false;
  if (!hasKeys(v, ['metric', 'expected', 'observed', 'observed_source', 'statement_row']))
    return false;
  // D8: the observed figure has a source exactly when it exists.
  const sourced =
    v.observed === null
      ? v.observed_source === null
      : oneOf(['STATEMENT_ROW', 'SHIPMENT'], v.observed_source);
  return (
    oneOf(METRICS, v.metric) &&
    isFigure(v.expected) &&
    isFigure(v.observed) &&
    sourced &&
    isStatementRow(v.statement_row)
  );
}

export function isFinding(v: unknown): v is AuditFinding {
  if (!isRecord(v)) return false;
  const keys = ['finding_id', 'rule', 'status', 'amount_vnd', 'created_at', 'resolved_at'];
  if (!hasKeys(v, [...keys, 'evidence'])) return false;
  const rule = v.rule;
  return (
    isUuid(v.finding_id) &&
    isRecord(rule) &&
    hasKeys(rule, ['code', 'title', 'description']) &&
    oneOf(RULE_CODES, rule.code) &&
    typeof rule.title === 'string' &&
    typeof rule.description === 'string' &&
    oneOf(FINDING_STATUSES, v.status) &&
    Number.isSafeInteger(v.amount_vnd) &&
    isTimestamp(v.created_at) &&
    (v.resolved_at === null || isTimestamp(v.resolved_at)) &&
    isEvidence(v.evidence)
  );
}

const FINDINGS_KEYS = [
  'shipment_id',
  'tracking_code',
  'order_code',
  'carrier_code',
  'finding_count',
  'findings_truncated',
  'findings',
];

/** Strict decode of `ShipmentFindings` for the requested shipment; anything else is off-contract. */
export function decodeFindings(v: unknown, shipmentId: string): ShipmentFindings | null {
  if (!isRecord(v) || !hasKeys(v, FINDINGS_KEYS)) return null;
  const list = v.findings;
  if (!Array.isArray(list) || list.length > MAX_FINDINGS || !list.every(isFinding)) return null;
  const ids = new Set(list.map((finding) => finding.finding_id.toLowerCase()));
  if (ids.size !== list.length) return null;
  const count = v.finding_count;
  if (typeof count !== 'number' || !Number.isSafeInteger(count)) return null;
  if (list.length !== Math.min(count, MAX_FINDINGS)) return null;
  const valid =
    isUuid(v.shipment_id) &&
    isUuid(shipmentId) &&
    v.shipment_id.toLowerCase() === shipmentId.toLowerCase() &&
    typeof v.tracking_code === 'string' &&
    typeof v.order_code === 'string' &&
    oneOf(CARRIERS, v.carrier_code) &&
    v.findings_truncated === count > MAX_FINDINGS;
  return valid ? (v as unknown as ShipmentFindings) : null;
}

/** `ShipmentFindingsResponse`: data and meta required; meta needs a correlation id. */
export function decodeResponse(body: unknown, shipmentId: string): FindingsRead | null {
  if (!isRecord(body) || !isRecord(body.meta)) return null;
  const correlationId = body.meta.correlation_id;
  if (typeof correlationId !== 'string' || correlationId === '') return null;
  const findings = decodeFindings(body.data, shipmentId);
  return findings ? { findings, correlationId } : null;
}

const KIND_BY_STATUS: Record<number, FindingsFailureKind> = {
  401: 'session',
  403: 'forbidden',
  404: 'not_found',
};

/**
 * GET /api/v1/shipments/{id}/findings. Failures are decided on the status line alone, before any
 * body is read, so a 401/403/404 holds even if the body never arrives. Server text is never shown.
 */
export async function fetchFindings(
  token: string,
  shipmentId: string,
  signal: AbortSignal
): Promise<FindingsRead> {
  let response: Response;
  try {
    response = await fetch(
      `${API_BASE}/api/v1/shipments/${encodeURIComponent(shipmentId)}/findings`,
      {
        cache: 'no-store',
        signal,
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      }
    );
  } catch (error) {
    if (signal.aborted) throw error;
    throw new FindingsError('unavailable');
  }
  const headerCorrelation = response.headers.get('x-correlation-id');
  if (response.status !== 200)
    throw new FindingsError(KIND_BY_STATUS[response.status] ?? 'unavailable', headerCorrelation);
  const body: unknown = await response.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const read = decodeResponse(body, shipmentId);
  if (!read) throw new FindingsError('unavailable', headerCorrelation);
  return read;
}

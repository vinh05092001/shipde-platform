import { sessionFetch as fetch } from '@/lib/session-transport';
import { capabilityOffOf } from '@/features/shop-entitlements/capability-off';
import type {
  CarrierPerformance,
  CarrierPerformanceResponse,
  CarrierPerformanceRow,
} from '@shipde/contracts';
import { parseDateTime } from '../shipment-drafts/date-time';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const CLIENT_TIMEOUT_MS = 30_000;

export const REPORT_TIME_ZONE = 'Asia/Ho_Chi_Minh' as const;
export const REPORT_FLOOR_DATE = '1970-01-01';
export const REPORT_MAX_DAYS = 92;
export const CARRIER_ORDER = ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'] as const;

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export type WindowFieldName = 'from' | 'to' | 'query';
export type WindowIssueCode =
  | 'INVALID_DATE'
  | 'OUT_OF_RANGE'
  | 'AFTER_TO'
  | 'IN_FUTURE'
  | 'RANGE_TOO_LONG'
  | 'UNKNOWN_PARAMETER';

export interface WindowFieldIssue {
  field: WindowFieldName;
  code: WindowIssueCode;
}

export interface RequestedWindow {
  from?: string;
  to?: string;
}

export type ReportFailureKind =
  | 'expired'
  | 'forbidden'
  | 'capability_off'
  | 'validation'
  | 'busy'
  | 'unavailable';

/** Carries a canonical failure kind, safe field issue codes, and correlation ID; never raw server text. */
export class CarrierPerformanceError extends Error {
  constructor(
    readonly kind: ReportFailureKind,
    readonly correlationId: string | null = null,
    readonly issues: readonly WindowFieldIssue[] = []
  ) {
    super(kind);
    this.name = 'CarrierPerformanceError';
  }
}

export interface CarrierPerformancePayload {
  data: CarrierPerformance;
  correlationId: string;
  evaluatedAt: string;
}

type Json = Record<string, unknown>;

const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const isSafeNonNegInt = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

const DATA_KEYS = ['from', 'to', 'time_zone', 'scope', 'carriers'] as const;
const META_KEYS = ['correlation_id', 'evaluated_at'] as const;
const ROW_KEYS = [
  'carrier_code',
  'shipments',
  'outcomes',
  'settled',
  'delivery_success_bps',
  'return_bps',
  'with_exception',
  'exception_bps',
  'cost',
] as const;
const OUTCOME_KEYS = [
  'in_progress',
  'delivered',
  'returned',
  'cancelled',
  'lost_or_damaged',
] as const;
const COST_KEYS = [
  'charged_shipments',
  'charged_fee_total',
  'average_charged_fee',
  'quoted_fee_of_charged',
  'fee_variance_total',
] as const;
const VALID_FIELDS = new Set<string>(['from', 'to', 'query']);
const VALID_CODES = new Set<string>([
  'INVALID_DATE',
  'OUT_OF_RANGE',
  'AFTER_TO',
  'IN_FUTURE',
  'RANGE_TOO_LONG',
  'UNKNOWN_PARAMETER',
]);

/**
 * Midnight UTC milliseconds for a strict YYYY-MM-DD calendar date, or null.
 * Uses setUTCFullYear (never Date.UTC) so years 0000-0099 are never mapped to 1900-1999
 * and invalid dates like Feb 30 never roll over.
 */
export function parseCalendarDateMs(value: unknown): number | null {
  const m = typeof value === 'string' ? DATE_RE.exec(value) : null;
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const probe = new Date(0);
  probe.setUTCFullYear(year, month - 1, day);
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return probe.getTime();
}

export type WindowValidationResult =
  | { ok: true; window: RequestedWindow | null }
  | { ok: false; issues: WindowFieldIssue[] };

/** Client-side date window check matching D3/D9: floor 1970-01-01, from <= to, at most 92 days. */
export function validateWindowInput(rawFrom: string, rawTo: string): WindowValidationResult {
  const from = rawFrom.trim();
  const to = rawTo.trim();
  if (!from && !to) return { ok: true, window: null };

  const issues: WindowFieldIssue[] = [];
  let fromMs: number | null = null;
  let toMs: number | null = null;

  if (from) {
    fromMs = parseCalendarDateMs(from);
    if (fromMs === null) issues.push({ field: 'from', code: 'INVALID_DATE' });
    else if (fromMs < 0) issues.push({ field: 'from', code: 'OUT_OF_RANGE' });
  }
  if (to) {
    toMs = parseCalendarDateMs(to);
    if (toMs === null) issues.push({ field: 'to', code: 'INVALID_DATE' });
    else if (toMs < 0) issues.push({ field: 'to', code: 'OUT_OF_RANGE' });
  }
  if (issues.length > 0) return { ok: false, issues };

  if (fromMs !== null && toMs !== null) {
    if (fromMs > toMs) return { ok: false, issues: [{ field: 'from', code: 'AFTER_TO' }] };
    if (toMs - fromMs > (REPORT_MAX_DAYS - 1) * DAY_MS) {
      return { ok: false, issues: [{ field: 'to', code: 'RANGE_TOO_LONG' }] };
    }
  }
  return {
    ok: true,
    window: {
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    },
  };
}

/** Exact half-up basis points using BigInt so counts never suffer float precision drift. */
export function expectedBps(part: number, whole: number): number | null {
  if (whole === 0) return null;
  const p = BigInt(part);
  const w = BigInt(whole);
  return Number((p * 20_000n + w) / (w * 2n));
}

function isValidRow(v: unknown): v is CarrierPerformanceRow {
  if (!hasExactly(v, ROW_KEYS)) return false;
  if (!CARRIER_ORDER.includes(v.carrier_code as (typeof CARRIER_ORDER)[number])) return false;
  if (!Number.isSafeInteger(v.shipments) || (v.shipments as number) < 1) return false;
  if (!hasExactly(v.outcomes, OUTCOME_KEYS)) return false;
  if (!hasExactly(v.cost, COST_KEYS)) return false;

  const o = v.outcomes;
  if (!OUTCOME_KEYS.every((k) => isSafeNonNegInt(o[k]))) return false;
  const shipments = v.shipments as number;
  const inProgress = o.in_progress as number;
  const delivered = o.delivered as number;
  const returned = o.returned as number;
  const cancelled = o.cancelled as number;
  const lostOrDamaged = o.lost_or_damaged as number;

  const outcomeSum =
    BigInt(inProgress) +
    BigInt(delivered) +
    BigInt(returned) +
    BigInt(cancelled) +
    BigInt(lostOrDamaged);
  if (outcomeSum !== BigInt(shipments)) return false;

  const settled = delivered + returned + lostOrDamaged;
  if (v.settled !== settled) return false;
  if (v.delivery_success_bps !== expectedBps(delivered, settled)) return false;
  if (v.return_bps !== expectedBps(returned, settled)) return false;
  if (!isSafeNonNegInt(v.with_exception) || (v.with_exception as number) > shipments) return false;
  if (v.exception_bps !== expectedBps(v.with_exception as number, shipments)) return false;

  const c = v.cost;
  if (!isSafeNonNegInt(c.charged_shipments) || (c.charged_shipments as number) > shipments) {
    return false;
  }
  const chargedShipments = c.charged_shipments as number;
  if (!isSafeNonNegInt(c.charged_fee_total) || !isSafeNonNegInt(c.quoted_fee_of_charged)) {
    return false;
  }
  if (!Number.isSafeInteger(c.fee_variance_total)) return false;

  const chargedTotal = BigInt(c.charged_fee_total as number);
  const quotedTotal = BigInt(c.quoted_fee_of_charged as number);
  if (chargedTotal - quotedTotal !== BigInt(c.fee_variance_total as number)) return false;

  if (chargedShipments === 0) {
    if (
      chargedTotal !== 0n ||
      quotedTotal !== 0n ||
      c.fee_variance_total !== 0 ||
      c.average_charged_fee !== null
    ) {
      return false;
    }
  } else {
    const expectedAvg = chargedTotal / BigInt(chargedShipments);
    if (!isSafeNonNegInt(c.average_charged_fee) || BigInt(c.average_charged_fee) !== expectedAvg) {
      return false;
    }
  }
  return true;
}

/**
 * Decodes CarrierPerformanceResponse fail-closed (D11). Rejects extra/missing keys, bad dates,
 * mismatched requested window bounds, non-canonical carrier order or duplicates, and broken
 * outcome/rate/integer-VND invariants.
 */
export function decodeCarrierPerformance(
  body: unknown,
  asked: RequestedWindow | null = null
): CarrierPerformancePayload | null {
  if (!hasExactly(body, ['data', 'meta'])) return null;
  if (!hasExactly(body.data, DATA_KEYS) || !hasExactly(body.meta, META_KEYS)) return null;

  const { data, meta } = body;
  if (typeof meta.correlation_id !== 'string' || meta.correlation_id.trim() === '') return null;
  if (typeof meta.evaluated_at !== 'string' || parseDateTime(meta.evaluated_at) === null) {
    return null;
  }

  const fromMs = parseCalendarDateMs(data.from);
  const toMs = parseCalendarDateMs(data.to);
  if (fromMs === null || toMs === null || fromMs < 0 || toMs < 0) return null;
  if (fromMs > toMs || toMs - fromMs > (REPORT_MAX_DAYS - 1) * DAY_MS) return null;
  if (asked?.from !== undefined && data.from !== asked.from) return null;
  if (asked?.to !== undefined && data.to !== asked.to) return null;

  if (data.time_zone !== REPORT_TIME_ZONE) return null;
  if (data.scope !== 'SHOP' && data.scope !== 'GRANTED') return null;
  if (!Array.isArray(data.carriers) || data.carriers.length > CARRIER_ORDER.length) return null;

  let prevOrder = -1;
  for (const row of data.carriers) {
    if (!isValidRow(row)) return null;
    const order = CARRIER_ORDER.indexOf(row.carrier_code);
    if (order <= prevOrder) return null;
    prevOrder = order;
  }

  const typed = body as CarrierPerformanceResponse;
  return {
    data: typed.data,
    correlationId: typed.meta.correlation_id,
    evaluatedAt: typed.meta.evaluated_at,
  };
}

export function parseValidationIssues(body: unknown): WindowFieldIssue[] {
  if (!isRecord(body) || !isRecord(body.error) || !Array.isArray(body.error.fields)) return [];
  const out: WindowFieldIssue[] = [];
  const seen = new Set<string>();
  for (const entry of body.error.fields) {
    if (!isRecord(entry)) continue;
    if (typeof entry.field !== 'string' || typeof entry.code !== 'string') continue;
    if (!VALID_FIELDS.has(entry.field) || !VALID_CODES.has(entry.code)) continue;
    const key = `${entry.field}:${entry.code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      field: entry.field as WindowFieldName,
      code: entry.code as WindowIssueCode,
    });
  }
  return out;
}

function correlationOf(body: unknown, res: Response): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta.correlation_id : null;
  if (typeof meta === 'string' && SAFE_ID.test(meta)) return meta;
  const header = res.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

export function failureOf(
  status: number,
  correlationId: string | null,
  body: unknown = null
): CarrierPerformanceError {
  if (status === 401) return new CarrierPerformanceError('expired', correlationId);
  if (status === 403) {
    // FEAT-ADM-06 (QA 10/12 N1): a capability the platform switched off is not a role refusal.
    // The report itself keeps FEAT-ADM-04's FORBIDDEN (ADM-06 L1); the panel also reads /me.
    return new CarrierPerformanceError(
      capabilityOffOf(body) ? 'capability_off' : 'forbidden',
      correlationId
    );
  }
  if (status === 400) {
    return new CarrierPerformanceError('validation', correlationId, parseValidationIssues(body));
  }
  if (status === 503) return new CarrierPerformanceError('busy', correlationId);
  return new CarrierPerformanceError('unavailable', correlationId);
}

export function buildCarrierPerformanceUrl(asked: RequestedWindow | null): string {
  const params = new URLSearchParams();
  if (asked?.from) params.set('from', asked.from);
  if (asked?.to) params.set('to', asked.to);
  const query = params.toString();
  return `${API_BASE}/api/v1/reports/carrier-performance${query ? `?${query}` : ''}`;
}

/**
 * GET /api/v1/reports/carrier-performance (FEAT-DASH-02 A1).
 * `onStatus` receives the HTTP status as soon as headers arrive so 401 handling does not wait
 * for a slow or broken response body. An abort rethrows without creating an error view.
 */
export async function fetchCarrierPerformance(
  token: string,
  asked: RequestedWindow | null,
  onStatus: (status: number) => void,
  signal: AbortSignal
): Promise<CarrierPerformancePayload> {
  const url = buildCarrierPerformanceUrl(asked);
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.any([signal, AbortSignal.timeout(CLIENT_TIMEOUT_MS)]),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new CarrierPerformanceError('unavailable', null);
  }

  onStatus(res.status);
  const body: unknown = await res.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const cid = correlationOf(body, res);
  if (res.status !== 200) throw failureOf(res.status, cid, body);

  const decoded = decodeCarrierPerformance(body, asked);
  if (!decoded) throw new CarrierPerformanceError('unavailable', cid);
  return decoded;
}

import { sessionFetch as fetch } from '@/lib/session-transport';
import type { RoleDashboard, RoleDashboardResponse } from '@shipde/contracts';
import { parseDateTime } from '../shipment-drafts/date-time';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const CLIENT_TIMEOUT_MS = 30_000;

export const DASHBOARD_PATH = '/api/v1/reports/dashboard';
export const DASHBOARD_TIME_ZONE = 'Asia/Ho_Chi_Minh' as const;
/** Asia/Ho_Chi_Minh is fixed UTC+7 with no daylight saving (FEAT-DASH-01 D2). */
const HCM_OFFSET_MS = 7 * 60 * 60 * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export type DashboardFailureKind = 'expired' | 'forbidden' | 'busy' | 'unavailable';

/** A canonical failure kind and correlation id; never raw server text (D15). */
export class RoleDashboardError extends Error {
  constructor(
    readonly kind: DashboardFailureKind,
    readonly correlationId: string | null = null
  ) {
    super(kind);
    this.name = 'RoleDashboardError';
  }
}

export interface RoleDashboardPayload {
  data: RoleDashboard;
  correlationId: string;
  evaluatedAt: string;
}

type Json = Record<string, unknown>;

const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

const DATA_KEYS = ['business_date', 'time_zone', 'scope', 'orders', 'exceptions', 'returns'];
const META_KEYS = ['correlation_id', 'evaluated_at'];
const ORDER_KEYS = ['created_today', 'created_last_7_days', 'created_by_day'];
const COUNT_KEYS = ['created_today', 'created_last_7_days'];
/** D21: one count per calendar day, oldest first, ending with business_date. */
export const DAYS_IN_SERIES = 7;
const EXCEPTION_KEYS = ['open', 'overdue', 'due_soon', 'opened_today'];
const RETURN_KEYS = ['expected', 'received_today'];

/** The Asia/Ho_Chi_Minh calendar day (YYYY-MM-DD) containing an instant (D2). */
export function businessDateOf(evaluatedAtMs: number): string {
  return new Date(evaluatedAtMs + HCM_OFFSET_MS).toISOString().slice(0, 10);
}

function validOrders(v: unknown): boolean {
  if (!hasExactly(v, ORDER_KEYS) || !COUNT_KEYS.every((k) => isCount(v[k]))) return false;
  // Today's window lies inside the seven-day window, so it can never count more.
  if ((v.created_today as number) > (v.created_last_7_days as number)) return false;
  // D21: seven daily counts that end with today and add up to the seven-day count.
  const days = v.created_by_day;
  if (!Array.isArray(days) || days.length !== DAYS_IN_SERIES || !days.every(isCount)) return false;
  const sum = days.reduce((total: number, n: number) => total + n, 0);
  return days[DAYS_IN_SERIES - 1] === v.created_today && sum === v.created_last_7_days;
}

function validExceptions(v: unknown): boolean {
  if (v === null) return true;
  if (!hasExactly(v, EXCEPTION_KEYS) || !EXCEPTION_KEYS.every((k) => isCount(v[k]))) return false;
  // Overdue and due-soon are disjoint subsets of the open cases (D8).
  return (v.overdue as number) + (v.due_soon as number) <= (v.open as number);
}

function validReturns(v: unknown): boolean {
  if (v === null) return true;
  return hasExactly(v, RETURN_KEYS) && RETURN_KEYS.every((k) => isCount(v[k]));
}

/**
 * Decodes RoleDashboardResponse fail-closed (D14): closed keys at every level, non-negative safe
 * integer counts, the D2/D8 subset invariants, a null-or-object section, and a business_date that
 * is the Ho Chi Minh day of meta.evaluated_at. Anything else is off-contract (null).
 */
export function decodeRoleDashboard(body: unknown): RoleDashboardPayload | null {
  if (!hasExactly(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (!hasExactly(data, DATA_KEYS) || !hasExactly(meta, META_KEYS)) return null;
  if (typeof meta.correlation_id !== 'string' || meta.correlation_id.trim() === '') return null;
  const evaluatedMs = parseDateTime(meta.evaluated_at);
  if (typeof meta.evaluated_at !== 'string' || evaluatedMs === null) return null;
  if (typeof data.business_date !== 'string' || !DATE_RE.test(data.business_date)) return null;
  if (data.business_date !== businessDateOf(evaluatedMs)) return null;
  if (data.time_zone !== DASHBOARD_TIME_ZONE) return null;
  if (data.scope !== 'SHOP' && data.scope !== 'GRANTED') return null;
  if (!validOrders(data.orders)) return null;
  if (!validExceptions(data.exceptions) || !validReturns(data.returns)) return null;
  const typed = body as unknown as RoleDashboardResponse;
  return {
    data: typed.data,
    correlationId: typed.meta.correlation_id,
    evaluatedAt: typed.meta.evaluated_at,
  };
}

/** True when every figure the caller may see is zero (D16): nothing arrived and nothing is open. */
export function isQuietDay(data: RoleDashboard): boolean {
  const { orders, exceptions, returns } = data;
  return (
    orders.created_last_7_days === 0 &&
    (exceptions === null || (exceptions.open === 0 && exceptions.opened_today === 0)) &&
    (returns === null || (returns.expected === 0 && returns.received_today === 0))
  );
}

function correlationOf(body: unknown, res: Response): string | null {
  const meta = isRecord(body) && isRecord(body.meta) ? body.meta.correlation_id : null;
  if (typeof meta === 'string' && SAFE_ID.test(meta)) return meta;
  const header = res.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

export function failureOf(status: number, correlationId: string | null): RoleDashboardError {
  if (status === 401) return new RoleDashboardError('expired', correlationId);
  if (status === 403) return new RoleDashboardError('forbidden', correlationId);
  if (status === 503) return new RoleDashboardError('busy', correlationId);
  return new RoleDashboardError('unavailable', correlationId);
}

export function buildRoleDashboardUrl(): string {
  return `${API_BASE}${DASHBOARD_PATH}`;
}

/**
 * GET /api/v1/reports/dashboard (FEAT-DASH-01 A1/A2), no query and no body.
 * `onStatus` sees the HTTP status as soon as headers arrive, so a 401 is handled even when the
 * body is slow or broken. An abort rethrows without producing an error view.
 */
export async function fetchRoleDashboard(
  token: string,
  onStatus: (status: number) => void,
  signal: AbortSignal
): Promise<RoleDashboardPayload> {
  let res: Response;
  try {
    res = await fetch(buildRoleDashboardUrl(), {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(CLIENT_TIMEOUT_MS)]),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new RoleDashboardError('unavailable', null);
  }
  onStatus(res.status);
  const body: unknown = await res.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const cid = correlationOf(body, res);
  if (res.status !== 200) throw failureOf(res.status, cid);
  const decoded = decodeRoleDashboard(body);
  if (!decoded) throw new RoleDashboardError('unavailable', cid);
  return decoded;
}

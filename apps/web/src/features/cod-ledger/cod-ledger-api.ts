import { sessionFetch as fetch } from '@/lib/session-transport';
import type {
  CodLedgerBankLeg,
  CodLedgerBankStatus,
  CodLedgerEntry,
  CodLedgerState,
  CodLedgerSummary,
  CodLedgerTotals,
} from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import { clientRequestId } from '@/features/claim-policies/claim-policies-api';
import { STATE_BADGE } from './labels';

export { clientRequestId };

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const CARRIERS = ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'] as const;
export const STATES = Object.keys(STATE_BADGE) as CodLedgerState[];
export const PAGE_SIZE = 50;

export type CarrierFilter = '' | CodLedgerEntry['carrier_code'];
export type LedgerPeriodFilter = { from: string; to: string };
export type FailureKind = 'session' | 'stale-session' | 'forbidden' | 'validation' | 'unavailable';

const BANK_STATUSES: readonly CodLedgerBankStatus[] = [
  'RECEIVED',
  'PARTIALLY_RECEIVED',
  'AWAITING_BANK',
  'NO_TRANSFER_DUE',
  'MULTIPLE_BATCHES',
  'NOT_IN_BATCH',
  'RESTRICTED',
];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PERIOD_DAYS = 92;

function parseCalendarDayMs(raw: string): number | null {
  if (!DATE_RE.test(raw)) return null;
  const d = new Date(`${raw}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw) return null;
  return d.getTime();
}

/** Validates inclusive Vietnam delivery window (D18: YYYY-MM-DD, to >= from, <= 92 days). */
export function validateLedgerPeriod(
  fromRaw: string,
  toRaw: string
): { ok: true; period: LedgerPeriodFilter | null } | { ok: false; error: string } {
  const from = fromRaw.trim();
  const to = toRaw.trim();
  if (from === '' && to === '') return { ok: true, period: null };
  if (from === '' || to === '') {
    return {
      ok: false,
      error: 'Nhập đủ cả Từ ngày và Đến ngày (YYYY-MM-DD) hoặc để trống cả hai.',
    };
  }
  const fromMs = parseCalendarDayMs(from);
  const toMs = parseCalendarDayMs(to);
  if (fromMs === null || toMs === null) {
    return { ok: false, error: 'Ngày kỳ giao phải đúng định dạng YYYY-MM-DD hợp lệ.' };
  }
  if (toMs < fromMs) {
    return { ok: false, error: 'Đến ngày không được nhỏ hơn Từ ngày.' };
  }
  const inclusiveDays = Math.round((toMs - fromMs) / 86_400_000) + 1;
  if (inclusiveDays > MAX_PERIOD_DAYS) {
    return { ok: false, error: 'Kỳ lọc tối đa 92 ngày (theo quy tắc D18).' };
  }
  return { ok: true, period: { from, to } };
}

/** Fixed Vietnamese text per kind: server messages are never shown (D14). */
const MESSAGES: Record<FailureKind, string> = {
  session: 'Phiên đăng nhập không còn hiệu lực.',
  'stale-session': 'Tab này đang dùng phiên cũ; một tab khác đã đăng nhập lại.',
  forbidden: 'Vai trò của bạn chưa được cấp quyền xem và kiểm tra đối soát COD.',
  validation: 'Bộ lọc không hợp lệ. Hãy xoá bộ lọc rồi tải lại.',
  unavailable: 'Chưa tải được sổ COD. Dữ liệu không thay đổi.',
};

export class CodLedgerApiError extends Error {
  constructor(
    readonly kind: FailureKind,
    readonly correlationId: string | null,
    /** Resolves to the body's correlation id once it arrives (bounded), else the first id. */
    readonly details: Promise<string> = Promise.resolve(correlationId ?? clientRequestId())
  ) {
    super(MESSAGES[kind]);
    this.name = 'CodLedgerApiError';
  }
}

export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const oneOf = (list: readonly string[], v: unknown) =>
  typeof v === 'string' && list.includes(v);
export const isVnd = (v: unknown, min = Number.MIN_SAFE_INTEGER): v is number =>
  Number.isSafeInteger(v) && (v as number) >= min;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown) => typeof v === 'string' && UUID.test(v);
const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;
/** Strict RFC 3339 on a real calendar day (Date.parse would turn Feb 30 into Mar 2). */
function isTimestamp(v: unknown) {
  const m = typeof v === 'string' ? TIMESTAMP.exec(v) : null;
  if (!m) return false;
  const day = new Date(0);
  day.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}
const ENTRY_KEYS =
  'shipment_id tracking_code order_code carrier_code delivered_at expected_cod_vnd carrier_reported_cod_vnd difference_vnd statement_count statement_reports state'.split(
    ' '
  );
export const closed = (v: Record<string, unknown>, keys: string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

function isReport(v: unknown) {
  return (
    isObject(v) &&
    closed(v, ['statement_id', 'carrier_reported_cod_vnd']) &&
    isUuid(v.statement_id) &&
    isVnd(v.carrier_reported_cod_vnd)
  );
}

/**
 * Amounts must agree with the state the API derived (FEAT-COD-01 D5): a line whose figures
 * contradict its own state is off-contract and never shown as a ledger figure.
 */
function consistent(e: CodLedgerEntry) {
  const reports = e.statement_reports;
  if (e.statement_count !== reports.length) return false;
  // One report per distinct statement, ordered by statement id (strictly ascending, as the API
  // sorts them): a repeated id would let two rows of one statement pass as MULTIPLE_STATEMENTS.
  const ids = reports.map((r) => r.statement_id.toLowerCase());
  for (let i = 1; i < ids.length; i++) if (!(ids[i - 1] < ids[i])) return false;
  if (e.state === 'AWAITING_CARRIER_REPORT' || e.state === 'MULTIPLE_STATEMENTS') {
    const count = e.state === 'AWAITING_CARRIER_REPORT' ? reports.length === 0 : reports.length > 1;
    return count && e.carrier_reported_cod_vnd === null && e.difference_vnd === null;
  }
  const reported = e.carrier_reported_cod_vnd;
  if (reports.length !== 1 || reported !== reports[0].carrier_reported_cod_vnd) return false;
  if (e.difference_vnd !== reported - e.expected_cod_vnd) return false;
  if (e.state === 'MATCHED') return e.difference_vnd === 0;
  return e.state === 'SHORT' ? e.difference_vnd < 0 : e.difference_vnd > 0;
}

export function isLedgerEntry(v: unknown): v is CodLedgerEntry {
  if (!isObject(v) || !closed(v, ENTRY_KEYS)) return false;
  const shaped =
    isUuid(v.shipment_id) &&
    typeof v.tracking_code === 'string' &&
    typeof v.order_code === 'string' &&
    oneOf(CARRIERS, v.carrier_code) &&
    (v.delivered_at === null || isTimestamp(v.delivered_at)) &&
    isVnd(v.expected_cod_vnd, 1) &&
    (v.carrier_reported_cod_vnd === null || isVnd(v.carrier_reported_cod_vnd)) &&
    (v.difference_vnd === null || isVnd(v.difference_vnd)) &&
    isVnd(v.statement_count, 0) &&
    Array.isArray(v.statement_reports) &&
    v.statement_reports.every(isReport) &&
    oneOf(STATES, v.state);
  return shaped && consistent(v as unknown as CodLedgerEntry);
}

/** Strict decode of CodLedgerListResponse; any other shape is a failure, never partial data. */
export function decodeLedger(body: unknown, page: number): CodLedgerEntry[] | null {
  if (!isObject(body) || !isObject(body.meta) || !Array.isArray(body.data)) return null;
  const { correlation_id: correlation, page: answered, page_size: size } = body.meta;
  if (typeof correlation !== 'string' || correlation === '') return null;
  if (answered !== page || size !== PAGE_SIZE || body.data.length > PAGE_SIZE) return null;
  return body.data.every(isLedgerEntry) ? (body.data as CodLedgerEntry[]) : null;
}

function isBankBatch(v: unknown): v is NonNullable<CodLedgerBankLeg['bank_batch']> {
  if (!isObject(v)) return false;
  const keys = ['batch_ref', 'carrier_statement_import_id', 'net_vnd', 'allocated_vnd'];
  if (Object.hasOwn(v, 'pending_statement_import_id')) {
    if (!isUuid(v.pending_statement_import_id)) return false;
    keys.push('pending_statement_import_id');
  }
  return (
    closed(v, keys) &&
    typeof v.batch_ref === 'string' &&
    v.batch_ref.length > 0 &&
    isUuid(v.carrier_statement_import_id) &&
    isVnd(v.net_vnd) &&
    isVnd(v.allocated_vnd, 0)
  );
}

function isBankLeg(v: unknown, expectedShipmentId: string): v is CodLedgerBankLeg {
  if (
    !isObject(v) ||
    !closed(v, ['shipment_id', 'bank_status', 'bank_received_cod_vnd', 'bank_batch'])
  ) {
    return false;
  }
  if (
    typeof v.shipment_id !== 'string' ||
    v.shipment_id.toLowerCase() !== expectedShipmentId.toLowerCase()
  ) {
    return false;
  }
  if (!oneOf(BANK_STATUSES, v.bank_status)) return false;
  const st = v.bank_status as CodLedgerBankStatus;
  if (st === 'RECEIVED') {
    return isVnd(v.bank_received_cod_vnd, 0) && isBankBatch(v.bank_batch);
  }
  if (st === 'PARTIALLY_RECEIVED' || st === 'AWAITING_BANK' || st === 'NO_TRANSFER_DUE') {
    return v.bank_received_cod_vnd === null && isBankBatch(v.bank_batch);
  }
  return v.bank_received_cod_vnd === null && v.bank_batch === null;
}

function isLedgerTotals(v: unknown, allowNullReported: boolean): v is CodLedgerTotals {
  if (
    !isObject(v) ||
    !closed(v, [
      'shipment_count',
      'expected_cod_vnd',
      'carrier_reported_cod_vnd',
      'bank_received_count',
      'bank_received_cod_vnd',
    ])
  ) {
    return false;
  }
  const reportedOk = allowNullReported
    ? v.carrier_reported_cod_vnd === null || isVnd(v.carrier_reported_cod_vnd, 0)
    : isVnd(v.carrier_reported_cod_vnd, 0);
  return (
    isVnd(v.shipment_count, 0) &&
    isVnd(v.expected_cod_vnd, 0) &&
    reportedOk &&
    isVnd(v.bank_received_count, 0) &&
    isVnd(v.bank_received_cod_vnd, 0)
  );
}

function isLedgerSummary(v: unknown): v is CodLedgerSummary {
  if (!isObject(v) || !closed(v, ['from', 'to', 'states', 'total'])) return false;
  if (typeof v.from !== 'string' || parseCalendarDayMs(v.from) === null) return false;
  if (typeof v.to !== 'string' || parseCalendarDayMs(v.to) === null) return false;
  if (!Array.isArray(v.states) || v.states.length !== STATES.length) return false;
  if (!isLedgerTotals(v.total, false)) return false;
  for (const row of v.states) {
    if (!isObject(row) || !closed(row, ['state', 'totals'])) return false;
    if (!oneOf(STATES, row.state)) return false;
    const allowNull =
      row.state === 'AWAITING_CARRIER_REPORT' || row.state === 'MULTIPLE_STATEMENTS';
    if (!isLedgerTotals(row.totals, allowNull)) return false;
  }
  return true;
}

export interface DecodedLedgerA2 {
  items: CodLedgerEntry[];
  bankLegs: Map<string, CodLedgerBankLeg> | null;
  summary: CodLedgerSummary | null;
}

/**
 * Decodes CodLedgerListResponse including optional Slice A2 `bank_legs` and `summary` (D20).
 * Legacy Slice B responses omitting `bank_legs`/`summary` remain accepted; malformed A2 fields fail closed.
 */
export function decodeLedgerA2(body: unknown, page: number): DecodedLedgerA2 | null {
  const items = decodeLedger(body, page);
  if (!items || !isObject(body)) return null;

  let bankLegs: Map<string, CodLedgerBankLeg> | null = null;
  if (Object.hasOwn(body, 'bank_legs') && body.bank_legs !== undefined) {
    if (!Array.isArray(body.bank_legs) || body.bank_legs.length !== items.length) return null;
    bankLegs = new Map<string, CodLedgerBankLeg>();
    for (let i = 0; i < items.length; i++) {
      const leg = body.bank_legs[i];
      if (!isBankLeg(leg, items[i].shipment_id)) return null;
      bankLegs.set(items[i].shipment_id, leg);
    }
  }

  let summary: CodLedgerSummary | null = null;
  if (Object.hasOwn(body, 'summary') && body.summary !== undefined && body.summary !== null) {
    if (!isLedgerSummary(body.summary)) return null;
    summary = body.summary;
  }

  return { items, bankLegs, summary };
}

const metaId = (body: unknown) =>
  isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
    ? body.meta.correlation_id || null
    : null;

export interface LedgerPage {
  items: CodLedgerEntry[];
  bankLegs: Map<string, CodLedgerBankLeg> | null;
  summary: CodLedgerSummary | null;
  correlationId: string;
}

/** A 200 answer's parsed body (null when unreadable) and its correlation id. */
export interface SessionAnswer {
  body: unknown;
  correlationId: string;
}

/**
 * GET `path` on the API with the session token; only a 200 resolves. A failure status rejects as
 * soon as it arrives, before the body: its kind comes from the status alone; `details` later
 * carries the body's id. Shared by the COD ledger and the FEAT-DASH-04 dashboard.
 */
export async function getSessionJson(
  token: string,
  path: string,
  signal: AbortSignal
): Promise<SessionAnswer> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      cache: 'no-store',
      signal,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new CodLedgerApiError('unavailable', clientRequestId());
  }
  const header = response.headers.get('x-correlation-id');
  if (!response.ok) {
    let kind: FailureKind = 'unavailable';
    if (response.status === 401)
      kind = storedSessionToken() === token ? 'session' : 'stale-session';
    else if (response.status === 403) kind = 'forbidden';
    else if (response.status === 400) kind = 'validation';
    // The screen shows the state at once with the header id, or this request's own id when the
    // header is missing, so a stalled body never leaves it without a code; the body's id replaces it.
    const fallback = header || clientRequestId();
    const details = response.json().then(metaId, () => null);
    throw new CodLedgerApiError(
      kind,
      fallback,
      details.then((id) => id ?? fallback)
    );
  }
  // D13: only 200 is the contract's answer; any other 2xx (e.g. 206 Partial Content) is off-contract
  // even when its JSON decodes, and is never shown as a complete page.
  if (response.status !== 200) {
    // D14: decided on the status line with the header id; the body's id replaces it when it arrives.
    const fallback = header || clientRequestId();
    const details = response.json().then(metaId, () => null);
    throw new CodLedgerApiError(
      'unavailable',
      fallback,
      details.then((id) => id ?? fallback)
    );
  }
  const body: unknown = await response.json().catch(() => null);
  return { body, correlationId: metaId(body) || header || clientRequestId() };
}

/** One page of the session shop's COD ledger (statuses as {@link getSessionJson}). */
export async function fetchCodLedger(
  token: string,
  carrier: CarrierFilter,
  page: number,
  signal: AbortSignal,
  period: LedgerPeriodFilter | null = null
): Promise<LedgerPage> {
  const query = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) });
  if (carrier) query.set('carrier_code', carrier);
  if (period) {
    query.set('from', period.from);
    query.set('to', period.to);
  }
  const { body, correlationId } = await getSessionJson(
    token,
    `/api/v1/cod-ledger?${query}`,
    signal
  );
  const decoded = decodeLedgerA2(body, page);
  if (!decoded) throw new CodLedgerApiError('unavailable', correlationId);
  return {
    items: decoded.items,
    bankLegs: decoded.bankLegs,
    summary: decoded.summary,
    correlationId,
  };
}

/**
 * The initial carrier filter from a drill-down link (`?carrier_code=GHN`, FEAT-DASH-04 D12): only a
 * canonical carrier code is taken; anything else opens the ledger unfiltered.
 */
export function carrierFromSearch(search: string | null): CarrierFilter {
  const code = search === null ? null : new URLSearchParams(search).get('carrier_code');
  return oneOf(CARRIERS, code) ? (code as CarrierFilter) : '';
}

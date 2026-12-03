import type { CodLedgerEntry } from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const CARRIERS = ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'] as const;
export const STATES = [
  'AWAITING_CARRIER_REPORT',
  'MATCHED',
  'SHORT',
  'OVER',
  'MULTIPLE_STATEMENTS',
] as const;
export const PAGE_SIZE = 50;

export type CarrierFilter = '' | CodLedgerEntry['carrier_code'];
export type FailureKind = 'session' | 'stale-session' | 'forbidden' | 'validation' | 'unavailable';

/** Fixed Vietnamese text per kind: server messages are never shown (D3). */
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

/** A client request id for support when neither the body nor the header carries one. */
export function clientRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The session token stored for this origin now (another tab may have replaced it). */
export function storedSessionToken(): string | null {
  try {
    return typeof window === 'undefined' ? null : localStorage.getItem('shipde_token');
  } catch {
    return null;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const oneOf = (list: readonly string[], v: unknown) => typeof v === 'string' && list.includes(v);
const isVnd = (v: unknown, min = Number.MIN_SAFE_INTEGER): v is number =>
  Number.isSafeInteger(v) && (v as number) >= min;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown) => typeof v === 'string' && UUID.test(v);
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
const ENTRY_KEYS = [
  'shipment_id',
  'tracking_code',
  'order_code',
  'carrier_code',
  'delivered_at',
  'expected_cod_vnd',
  'carrier_reported_cod_vnd',
  'difference_vnd',
  'statement_count',
  'statement_reports',
  'state',
];
const closed = (v: Record<string, unknown>, keys: string[]) =>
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

const ERROR_BODY_MS = 2000;

/** The error body's correlation id, waited for at most ERROR_BODY_MS. */
async function bodyCorrelation(response: Response, fallback: string): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((done) => {
    timer = setTimeout(() => done(null), ERROR_BODY_MS);
  });
  const read = response.json().then(
    (body: unknown) =>
      isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
        ? body.meta.correlation_id || null
        : null,
    () => null
  );
  try {
    return (await Promise.race([read, timeout])) ?? fallback;
  } finally {
    clearTimeout(timer);
  }
}

export interface LedgerPage {
  items: CodLedgerEntry[];
  correlationId: string;
}

/**
 * One page of the session shop's COD ledger. A failure status rejects as soon as it arrives,
 * before the body: its kind comes from the status alone; `details` later carries the body's id.
 */
export async function fetchCodLedger(
  token: string,
  carrier: CarrierFilter,
  page: number,
  signal: AbortSignal
): Promise<LedgerPage> {
  const query = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) });
  if (carrier) query.set('carrier_code', carrier);
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/cod-ledger?${query}`, {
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
    const fallback = header || clientRequestId();
    throw new CodLedgerApiError(kind, header, bodyCorrelation(response, fallback));
  }
  const body: unknown = await response.json().catch(() => null);
  const fromMeta =
    isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
      ? body.meta.correlation_id
      : null;
  const correlationId = fromMeta || header || clientRequestId();
  const items = decodeLedger(body, page);
  if (!items) throw new CodLedgerApiError('unavailable', correlationId);
  return { items, correlationId };
}

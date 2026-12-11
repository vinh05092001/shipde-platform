import { sessionFetch as fetch } from '@/lib/session-transport';
import type {
  SettlementBatch,
  SettlementBatchPeriodTotals,
  SettlementBatchWaybill,
  SettlementBatchWaybillTotals,
  SettlementPeriod,
} from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const PERIOD_PAGE_SIZE = 200;
export const PAGE_SIZE = 50;

export type ReadFailureKind = 'session' | 'forbidden' | 'not-found' | 'invalid' | 'unavailable';

/** A failed read: the kind comes from the status alone; server text is never kept (D24). */
export class BatchReadError extends Error {
  constructor(
    readonly kind: ReadFailureKind,
    readonly correlationId: string | null
  ) {
    super(kind);
    this.name = 'BatchReadError';
  }
}

export interface ReadPage<T, Totals> {
  items: T[];
  totals: Totals;
  page: number;
  correlationId: string | null;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const closed = (v: Json, keys: readonly string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const keys = (list: string) => list.split(' ');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;
const MAX = Number.MAX_SAFE_INTEGER;

const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const isInt = (v: unknown, min: number, max = MAX): v is number =>
  Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;
const oneOf = (v: unknown, list: readonly string[]) => typeof v === 'string' && list.includes(v);
/** A real calendar day (Date.parse would turn Feb 30 into Mar 2). */
function isDay(v: unknown, pattern: RegExp): v is string {
  const m = typeof v === 'string' ? pattern.exec(v) : null;
  if (!m) return false;
  const day = new Date(0);
  day.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}
const isDate = (v: unknown) => isDay(v, DATE);
const isTime = (v: unknown) => isDay(v, TIME);

const PERIOD_KEYS = keys(
  'id carrier_account_id period_start period_end status closed_at closed_by created_by created_at'
);
const BATCH_KEYS = keys(
  'id period_id carrier_account_id external_batch_ref carrier_reported_amount_vnd carrier_reported_waybill_count carrier_transfer_status carrier_reported_on bank_status bank_received_amount_vnd bank_observed_amount_vnd bank_observation_version created_at updated_at'
);
const PERIOD_TOTAL_KEYS = keys(
  'batch_count carrier_reported_amount_vnd carrier_reported_waybill_count batches_without_waybill_count bank_received_amount_vnd batches_without_bank_data'
);
const LINE_KEYS = keys('id row_number waybill cod_vnd fee_total_vnd net_vnd');
const LINE_TOTAL_KEYS = keys(
  'line_count cod_vnd fee_total_vnd net_vnd carrier_reported_amount_vnd difference_vnd control_status carrier_reported_waybill_count waybill_count_status'
);

/** D23: OPEN exactly while closed_at/closed_by are null; the end is not before the start. */
export function isPeriod(v: unknown): v is SettlementPeriod {
  if (!isObject(v) || !closed(v, PERIOD_KEYS)) return false;
  const open = v.status === 'OPEN';
  return (
    isUuid(v.id) &&
    isUuid(v.carrier_account_id) &&
    isDate(v.period_start) &&
    isDate(v.period_end) &&
    (v.period_end as string) >= (v.period_start as string) &&
    oneOf(v.status, ['OPEN', 'CLOSED']) &&
    (open ? v.closed_at === null : isTime(v.closed_at)) &&
    (open ? v.closed_by === null : isUuid(v.closed_by)) &&
    isUuid(v.created_by) &&
    isTime(v.created_at)
  );
}

/** FEAT-BAT-02 `bankStatusFor`: the bank status follows only the bank total and the amount. */
function bankStatusFor(amount: number, received: number | null) {
  if (received === null) return 'NO_DATA';
  if (received === 0) return 'UNMATCHED';
  if (received === amount) return 'MATCHED_FULL';
  return received < amount ? 'RECEIVED_SHORT' : 'RECEIVED_OVER';
}

/** D23: each status agrees with its own columns, and the batch belongs to the asked period. */
export function isBatch(v: unknown, periodId: string): v is SettlementBatch {
  if (!isObject(v) || !closed(v, BATCH_KEYS)) return false;
  const reported = v.carrier_transfer_status === 'REPORTED';
  return (
    isUuid(v.id) &&
    v.period_id === periodId &&
    isUuid(v.carrier_account_id) &&
    typeof v.external_batch_ref === 'string' &&
    v.external_batch_ref !== '' &&
    isInt(v.carrier_reported_amount_vnd, 0) &&
    (v.carrier_reported_waybill_count === null ||
      isInt(v.carrier_reported_waybill_count, 0, 1_000_000)) &&
    oneOf(v.carrier_transfer_status, ['NOT_REPORTED', 'REPORTED']) &&
    (reported ? isDate(v.carrier_reported_on) : v.carrier_reported_on === null) &&
    (v.bank_received_amount_vnd === null || isInt(v.bank_received_amount_vnd, 0)) &&
    (v.bank_observed_amount_vnd === null || isInt(v.bank_observed_amount_vnd, 0)) &&
    isInt(v.bank_observation_version, 0, 2_147_483_647) &&
    v.bank_status ===
      bankStatusFor(v.carrier_reported_amount_vnd as number, v.bank_received_amount_vnd as never) &&
    isTime(v.created_at) &&
    isTime(v.updated_at)
  );
}

export function isPeriodTotals(v: unknown): v is SettlementBatchPeriodTotals {
  if (!isObject(v) || !closed(v, PERIOD_TOTAL_KEYS)) return false;
  if (!PERIOD_TOTAL_KEYS.every((k) => isInt(v[k], 0))) return false;
  const count = v.batch_count as number;
  return (
    (v.batches_without_waybill_count as number) <= count &&
    (v.batches_without_bank_data as number) <= count
  );
}

export function isWaybill(v: unknown): v is SettlementBatchWaybill {
  return (
    isObject(v) &&
    closed(v, LINE_KEYS) &&
    isUuid(v.id) &&
    isInt(v.row_number, 1) &&
    typeof v.waybill === 'string' &&
    isInt(v.cod_vnd, 0) &&
    isInt(v.fee_total_vnd, 0) &&
    v.net_vnd === v.cod_vnd - v.fee_total_vnd
  );
}

/** D23: the totals follow the A3 rules (D16, D20); a contradicting answer is not shown. */
export function isWaybillTotals(v: unknown): v is SettlementBatchWaybillTotals {
  if (!isObject(v) || !closed(v, LINE_TOTAL_KEYS)) return false;
  const shaped =
    isInt(v.line_count, 0) &&
    isInt(v.cod_vnd, 0) &&
    isInt(v.fee_total_vnd, 0) &&
    isInt(v.carrier_reported_amount_vnd, 0) &&
    (v.carrier_reported_waybill_count === null ||
      isInt(v.carrier_reported_waybill_count, 0, 1_000_000));
  if (!shaped) return false;
  const net = (v.cod_vnd as number) - (v.fee_total_vnd as number);
  const difference = net - (v.carrier_reported_amount_vnd as number);
  const control = v.line_count === 0 ? 'NO_LINES' : difference === 0 ? 'MATCHED' : 'MISMATCH';
  const stated = v.carrier_reported_waybill_count;
  const count = stated === null ? 'NOT_STATED' : stated === v.line_count ? 'MATCHED' : 'MISMATCH';
  return (
    v.net_vnd === net &&
    v.difference_vnd === difference &&
    Number.isSafeInteger(difference) &&
    v.control_status === control &&
    v.waybill_count_status === count
  );
}

/** A list answer `{data, totals?, meta}` whose meta echoes the asked page and size, else null. */
function decodeList<T, Totals>(
  body: unknown,
  page: number,
  size: number,
  item: (v: unknown) => boolean,
  totals: ((v: unknown) => boolean) | null
): { items: T[]; totals: Totals } | null {
  const top = totals ? ['data', 'meta', 'totals'] : ['data', 'meta'];
  if (!isObject(body) || !closed(body, top) || !isObject(body.meta)) return null;
  const meta = body.meta;
  if (!closed(meta, ['correlation_id', 'page', 'page_size'])) return null;
  if (typeof meta.correlation_id !== 'string' || meta.page !== page || meta.page_size !== size)
    return null;
  if (!Array.isArray(body.data) || body.data.length > size || !body.data.every(item)) return null;
  if (totals && !totals(body.totals)) return null;
  return { items: body.data as T[], totals: (totals ? body.totals : null) as Totals };
}

export function correlationOf(res: Response, body: unknown): string | null {
  const meta = isObject(body) && isObject(body.meta) ? body.meta : {};
  const id =
    typeof meta.correlation_id === 'string'
      ? meta.correlation_id
      : res.headers.get('x-correlation-id');
  return id && SAFE_ID.test(id) ? id : null;
}

const KIND_BY_STATUS: Record<number, ReadFailureKind> = {
  400: 'invalid',
  401: 'session',
  403: 'forbidden',
  404: 'not-found',
};

async function readList<T, Totals>(
  token: string,
  path: string,
  page: number,
  size: number,
  signal: AbortSignal,
  decode: (body: unknown) => { items: T[]; totals: Totals } | null
): Promise<ReadPage<T, Totals>> {
  const query = new URLSearchParams({ page: String(page), page_size: String(size) });
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/api/v1${path}?${query}`, {
      cache: 'no-store',
      signal,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new BatchReadError('unavailable', null);
  }
  const body: unknown = await res.json().catch(() => null);
  const correlationId = correlationOf(res, body);
  if (res.status !== 200)
    throw new BatchReadError(KIND_BY_STATUS[res.status] ?? 'unavailable', correlationId);
  const list = decode(body);
  if (!list) throw new BatchReadError('unavailable', correlationId);
  return { ...list, page, correlationId };
}

/** `GET /audit-periods`: the newest visible periods, one page of 200 (D22). */
export function fetchPeriods(token: string, signal: AbortSignal) {
  return readList<SettlementPeriod, null>(
    token,
    '/audit-periods',
    1,
    PERIOD_PAGE_SIZE,
    signal,
    (body) => decodeList(body, 1, PERIOD_PAGE_SIZE, isPeriod, null)
  );
}

/** `GET /audit-periods/{id}/settlement-batches` with the A2 period totals. */
export function fetchBatches(token: string, periodId: string, page: number, signal: AbortSignal) {
  return readList<SettlementBatch, SettlementBatchPeriodTotals>(
    token,
    `/audit-periods/${encodeURIComponent(periodId)}/settlement-batches`,
    page,
    PAGE_SIZE,
    signal,
    (body) => decodeList(body, page, PAGE_SIZE, (v) => isBatch(v, periodId), isPeriodTotals)
  );
}

/** `GET …/settlement-batches/{batchId}/waybills` with the A3 whole-batch totals and flags. */
export function fetchWaybills(
  token: string,
  periodId: string,
  batchId: string,
  page: number,
  signal: AbortSignal
) {
  const path = `/audit-periods/${encodeURIComponent(periodId)}/settlement-batches/${encodeURIComponent(batchId)}/waybills`;
  return readList<SettlementBatchWaybill, SettlementBatchWaybillTotals>(
    token,
    path,
    page,
    PAGE_SIZE,
    signal,
    (body) => decodeList(body, page, PAGE_SIZE, isWaybill, isWaybillTotals)
  );
}

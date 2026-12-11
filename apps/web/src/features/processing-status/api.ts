import { sessionFetch as fetch } from '@/lib/session-transport';
import type {
  StatementWaybillProcessingStatus,
  StatementWaybillProcessingStatusPage,
} from '@shipde/contracts';
import { correlationOf } from '../waybill-matching/api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const CLIENT_TIMEOUT_MS = 30_000;
/** Rows asked per page (D14); the server allows 1–100. */
export const PAGE_LIMIT = 50;

export type ProcessingStatus = StatementWaybillProcessingStatus['status'];
export type ImportStatus = StatementWaybillProcessingStatusPage['import_status'];
export const PROCESSING_STATUSES: readonly ProcessingStatus[] = [
  'MATCHED',
  'CARRIER_ONLY',
  'AMBIGUOUS',
  'DATA_INCOMPLETE',
];

/** How a read failed (D15); `unknown` covers 400, 5xx, no answer and anything off-contract. */
export type StatusFailure = 'expired' | 'forbidden' | 'not_found' | 'not_matched' | 'unknown';

/** Carries a kind and a lookup code only; server text is never shown (D15). */
export class StatusError extends Error {
  constructor(
    readonly kind: StatusFailure,
    readonly correlationId: string | null
  ) {
    super(kind);
    this.name = 'StatusError';
  }
}

export interface StatusPage {
  page: StatementWaybillProcessingStatusPage;
  correlationId: string;
}

/** What a later page must continue (D13): the same statement, after the last loaded row. */
export interface Continuation {
  importStatus: ImportStatus;
  carrierAccountId: string;
  afterRow: number;
  waybills: ReadonlySet<string>;
}

type Json = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const CURSOR = /^[A-Za-z0-9_-]{1,512}$/;
const PAGE_KEYS = [
  'import_id',
  'carrier_account_id',
  'import_status',
  'normalization_version',
  'items',
  'next_cursor',
];
const ITEM_KEYS = [
  'normalized_waybill',
  'status',
  'first_row_number',
  'line_count',
  'matched_shipment',
];
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: unknown, keys: readonly string[]): v is Json =>
  isRecord(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const isCount = (v: unknown, min: number): v is number =>
  Number.isSafeInteger(v) && (v as number) >= min;

/** A2 D8/D10: a shipment only on MATCHED, and `in_scope` exactly when an id is named. */
function shipmentFits(status: unknown, shipment: unknown): boolean {
  if (status !== 'MATCHED') return shipment === null;
  if (!hasExactly(shipment, ['id', 'in_scope'])) return false;
  return shipment.in_scope === true ? isUuid(shipment.id) : shipment.id === null;
}

/** A BLOCKED statement lists only DATA_INCOMPLETE; a STAGED one never does (A2 D8). */
const statusFits = (status: unknown, importStatus: ImportStatus) =>
  importStatus === 'BLOCKED'
    ? status === 'DATA_INCOMPLETE'
    : PROCESSING_STATUSES.includes(status as ProcessingStatus) && status !== 'DATA_INCOMPLETE';

/**
 * D13: StatementWaybillProcessingStatusResponse, closed, for exactly the import requested and,
 * for a later page, continuing `after`. Anything else is null.
 */
export function decodeStatusPage(
  body: unknown,
  importId: string,
  after: Continuation | null
): StatusPage | null {
  if (!hasExactly(body, ['data', 'meta']) || !hasExactly(body.meta, ['correlation_id']))
    return null;
  const cid = body.meta.correlation_id;
  const d = body.data;
  if (typeof cid !== 'string' || !SAFE_ID.test(cid) || !hasExactly(d, PAGE_KEYS)) return null;
  const importStatus = d.import_status;
  if (importStatus !== 'STAGED' && importStatus !== 'BLOCKED') return null;
  const next = d.next_cursor;
  const items = d.items;
  const account = d.carrier_account_id;
  const header =
    isUuid(d.import_id) &&
    d.import_id.toLowerCase() === importId.toLowerCase() &&
    isUuid(account) &&
    d.normalization_version === 1 &&
    (next === null || (typeof next === 'string' && CURSOR.test(next))) &&
    Array.isArray(items) &&
    items.length <= PAGE_LIMIT;
  if (!header || !isUuid(account)) return null;
  if (
    after &&
    (after.importStatus !== importStatus ||
      after.carrierAccountId.toLowerCase() !== account.toLowerCase())
  )
    return null;
  let row = after?.afterRow ?? 0;
  const seen = new Set(after?.waybills);
  for (const item of items as unknown[]) {
    if (!hasExactly(item, ITEM_KEYS)) return null;
    const waybill = item.normalized_waybill;
    const valid =
      typeof waybill === 'string' &&
      waybill.length > 0 &&
      !seen.has(waybill) &&
      statusFits(item.status, importStatus) &&
      isCount(item.first_row_number, row + 1) &&
      isCount(item.line_count, 1) &&
      shipmentFits(item.status, item.matched_shipment);
    if (!valid) return null;
    seen.add(waybill);
    row = item.first_row_number as number;
  }
  return { page: d as unknown as StatementWaybillProcessingStatusPage, correlationId: cid };
}

/** The failure kind of a non-200 answer: its status, and the 409's error code (D15). */
export function statusFailureOf(status: number, body: unknown, cid: string | null): StatusError {
  const code = isRecord(body) && isRecord(body.error) ? body.error.code : null;
  if (status === 401) return new StatusError('expired', cid);
  if (status === 403) return new StatusError('forbidden', cid);
  if (status === 404) return new StatusError('not_found', cid);
  if (status === 409 && code === 'WAYBILL_MATCH_NOT_RUN')
    return new StatusError('not_matched', cid);
  return new StatusError('unknown', cid);
}

/** The request of one page (D14): `limit` and, after the first page, the cursor once. */
export function statusPageUrl(
  importId: string,
  cursor: string | null,
  status: ProcessingStatus | null = null
): string {
  const params = new URLSearchParams({ limit: String(PAGE_LIMIT) });
  if (cursor) params.set('cursor', cursor);
  if (status) params.set('status', status);
  return `${API_BASE}/api/v1/carrier-statements/imports/${encodeURIComponent(importId)}/waybill-processing-statuses?${params}`;
}

/**
 * GET listStatementWaybillProcessingStatuses, no body. `onStatus` sees the status line before the
 * body is read, so a 401 signs out even if the body is slow or broken. An abort is rethrown.
 */
export async function readStatusPage(
  token: string,
  importId: string,
  cursor: string | null,
  after: Continuation | null,
  onStatus: (status: number) => void,
  signal: AbortSignal,
  status: ProcessingStatus | null = null
): Promise<StatusPage> {
  let res: Response;
  try {
    res = await fetch(statusPageUrl(importId, cursor, status), {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(CLIENT_TIMEOUT_MS)]),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new StatusError('unknown', null);
  }
  onStatus(res.status);
  const body: unknown = await res.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const cid = correlationOf(body, res);
  if (res.status !== 200) throw statusFailureOf(res.status, body, cid);
  const decoded = decodeStatusPage(body, importId, after);
  if (!decoded || (status && decoded.page.items.some((item) => item.status !== status))) {
    throw new StatusError('unknown', cid);
  }
  return decoded;
}

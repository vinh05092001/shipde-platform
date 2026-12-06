import type {
  OrderIngestionBatch,
  OrderIngestionBatchSummary,
  OrderIngestionStoredRow,
} from '@shipde/contracts';
import { callApi, correlationOf, hasExactly, isRecord, safeCorrelation, UUID } from './http';
import { type FieldIssue, fieldIssues, type IngestSource, SOURCES } from './ingestion-api';

const SOURCE_SET = new Set<string>(SOURCES);
const CHANNEL_SET = new Set<string>(['API', 'FILE']);
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const EXTERNAL_ID = /^[!-~]{1,128}$/;

const SUMMARY_KEYS = [
  'batch_id',
  'source_system',
  'channel',
  'ingested_at',
  'ingested_by',
  'row_count',
  'created',
  'replayed',
  'rejected',
] as const;

const DETAIL_KEYS = [...SUMMARY_KEYS, 'rows'] as const;
const ROW_KEYS = ['row_no', 'external_order_id', 'outcome', 'order_id', 'error'] as const;

export type HistoryPage = {
  items: OrderIngestionBatchSummary[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  correlationId: string;
};

export type HistoryDetail = {
  batch: OrderIngestionBatch;
  correlationId: string;
};

export type HistoryFailure = 'expired' | 'forbidden' | 'not_found' | 'invalid' | 'unavailable';

export class HistoryError extends Error {
  constructor(
    readonly kind: HistoryFailure,
    readonly correlationId: string | null
  ) {
    super(kind);
    this.name = 'HistoryError';
  }
}

const isNonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

const isIsoDateTime = (v: unknown): v is string =>
  typeof v === 'string' && v.length >= 20 && !Number.isNaN(Date.parse(v));

function decodeSummaryFields(d: Record<string, unknown>): OrderIngestionBatchSummary | null {
  if (typeof d.batch_id !== 'string' || !UUID.test(d.batch_id)) return null;
  if (typeof d.source_system !== 'string' || !SOURCE_SET.has(d.source_system)) return null;
  if (typeof d.channel !== 'string' || !CHANNEL_SET.has(d.channel)) return null;
  if (!isIsoDateTime(d.ingested_at)) return null;
  if (typeof d.ingested_by !== 'string' || !UUID.test(d.ingested_by)) return null;
  if (
    !isNonNegInt(d.row_count) ||
    !isNonNegInt(d.created) ||
    !isNonNegInt(d.replayed) ||
    !isNonNegInt(d.rejected)
  ) {
    return null;
  }
  if (d.row_count < 1 || d.created + d.replayed + d.rejected !== d.row_count) return null;
  return {
    batch_id: d.batch_id,
    source_system: d.source_system as IngestSource,
    channel: d.channel as OrderIngestionBatchSummary['channel'],
    ingested_at: d.ingested_at,
    ingested_by: d.ingested_by,
    row_count: d.row_count,
    created: d.created,
    replayed: d.replayed,
    rejected: d.rejected,
  };
}

function decodeStoredRow(raw: unknown, rowNo: number): OrderIngestionStoredRow | null {
  if (!hasExactly(raw, ROW_KEYS) || raw.row_no !== rowNo) return null;
  const id = raw.external_order_id;
  if (id !== null && (typeof id !== 'string' || !EXTERNAL_ID.test(id))) return null;
  if (raw.outcome === 'REJECTED') {
    const e = raw.error;
    if (raw.order_id !== null || !hasExactly(e, ['code', 'status', 'fields'])) return null;
    const fields: FieldIssue[] | null = fieldIssues(e.fields);
    if (typeof e.code !== 'string' || !CODE.test(e.code) || !fields) return null;
    if (!Number.isSafeInteger(e.status) || (e.status as number) < 400 || (e.status as number) > 499)
      return null;
    return {
      row_no: rowNo,
      external_order_id: id,
      outcome: 'REJECTED',
      order_id: null,
      error: { code: e.code, status: e.status as number, fields },
    };
  }
  if (raw.outcome !== 'CREATED' && raw.outcome !== 'REPLAYED') return null;
  if (typeof raw.order_id !== 'string' || !UUID.test(raw.order_id) || raw.error !== null)
    return null;
  if (id === null) return null;
  return {
    row_no: rowNo,
    external_order_id: id,
    outcome: raw.outcome,
    order_id: raw.order_id,
    error: null,
  };
}

/** Strict decoder for GET /api/v1/orders/ingestions (OrderIngestionBatchListResponse). */
export function decodeBatchList(
  body: unknown,
  expectedPage: number,
  expectedPageSize: number
): HistoryPage | null {
  if (!hasExactly(body, ['data', 'meta'])) return null;
  if (!hasExactly(body.meta, ['correlation_id', 'page', 'page_size', 'has_more'])) return null;
  const { correlation_id, page, page_size, has_more } = body.meta;
  if (!safeCorrelation(correlation_id)) return null;
  if (page !== expectedPage || page_size !== expectedPageSize || typeof has_more !== 'boolean')
    return null;
  if (!Array.isArray(body.data)) return null;
  const items: OrderIngestionBatchSummary[] = [];
  for (const raw of body.data) {
    if (!hasExactly(raw, SUMMARY_KEYS)) return null;
    const summary = decodeSummaryFields(raw);
    if (!summary) return null;
    items.push(summary);
  }
  return {
    items,
    page,
    pageSize: page_size,
    hasMore: has_more,
    correlationId: correlation_id,
  };
}

/** Strict decoder for GET /api/v1/orders/ingestions/{batch_id} (OrderIngestionBatchEnvelope). */
export function decodeBatchDetail(body: unknown, expectedBatchId: string): HistoryDetail | null {
  if (!hasExactly(body, ['data', 'meta']) || !hasExactly(body.meta, ['correlation_id']))
    return null;
  const correlationId = body.meta.correlation_id;
  if (!safeCorrelation(correlationId) || !hasExactly(body.data, DETAIL_KEYS)) return null;
  const summary = decodeSummaryFields(body.data);
  if (!summary || summary.batch_id !== expectedBatchId) return null;
  if (!Array.isArray(body.data.rows) || body.data.rows.length !== summary.row_count) return null;
  const rows: OrderIngestionStoredRow[] = [];
  for (const [i, raw] of body.data.rows.entries()) {
    const row = decodeStoredRow(raw, i + 1);
    if (!row) return null;
    rows.push(row);
  }
  const tally = (o: OrderIngestionStoredRow['outcome']) =>
    rows.filter((r) => r.outcome === o).length;
  if (
    summary.created !== tally('CREATED') ||
    summary.replayed !== tally('REPLAYED') ||
    summary.rejected !== tally('REJECTED')
  ) {
    return null;
  }
  return {
    batch: { ...summary, rows },
    correlationId,
  };
}

/** Maps an HTTP status (0 for network/timeout) to a closed history failure state. */
export function historyFailureOf(status: number): HistoryFailure {
  if (status === 401) return 'expired';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 400) return 'invalid';
  return 'unavailable';
}

/** GET /api/v1/orders/ingestions (listOrderIngestions). */
export async function listOrderIngestions(
  token: string,
  page: number,
  pageSize: number,
  onExpired: () => void,
  signal: AbortSignal
): Promise<HistoryPage> {
  const qs = new URLSearchParams({ page: String(page), page_size: String(pageSize) });
  const { status, body, res } = await callApi(
    `/api/v1/orders/ingestions?${qs.toString()}`,
    { token, method: 'GET' },
    onExpired,
    signal
  );
  const correlationId = correlationOf(body, res);
  if (status !== 200) throw new HistoryError(historyFailureOf(status), correlationId);
  const decoded = decodeBatchList(body, page, pageSize);
  if (!decoded) throw new HistoryError('unavailable', correlationId);
  return decoded;
}

/** GET /api/v1/orders/ingestions/{batch_id} (getOrderIngestion). */
export async function getOrderIngestion(
  token: string,
  batchId: string,
  onExpired: () => void,
  signal: AbortSignal
): Promise<HistoryDetail> {
  const { status, body, res } = await callApi(
    `/api/v1/orders/ingestions/${encodeURIComponent(batchId)}`,
    { token, method: 'GET' },
    onExpired,
    signal
  );
  const correlationId = correlationOf(body, res);
  if (status !== 200) throw new HistoryError(historyFailureOf(status), correlationId);
  const decoded = decodeBatchDetail(body, batchId);
  if (!decoded) throw new HistoryError('unavailable', correlationId);
  return decoded;
}

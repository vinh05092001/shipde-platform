import type { OrderIngestionInput, OrderIngestionResult } from '@shipde/contracts';
import { callApi, correlationOf, hasExactly, isRecord, safeCorrelation, UUID } from './http';

export type IngestSource = OrderIngestionInput['source_system'];
export const SOURCES: readonly IngestSource[] = ['PANCAKE', 'HARAVAN', 'SAPO', 'KIOTVIET'];
export const MAX_ROWS = 100;

export type FieldIssue = { field: string; code: string };
export type IngestRow = {
  row_no: number;
  external_order_id: string | null;
  outcome: 'CREATED' | 'REPLAYED' | 'REJECTED';
  order_id: string | null;
  error: { code: string; status: number; fields: FieldIssue[] } | null;
};
export type IngestResult = Omit<OrderIngestionResult, 'rows'> & { rows: IngestRow[] };

/** D21: why batch text was not sent. */
export type BatchProblem = 'not_json' | 'no_rows' | 'too_many' | 'bad_row';

/** D21: the rows of an exported batch (an array, or an object holding it under `orders`). */
export function parseBatch(
  text: string
): { rows: Record<string, unknown>[] } | { problem: BatchProblem } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { problem: 'not_json' };
  }
  const rows = Array.isArray(parsed) ? parsed : isRecord(parsed) ? parsed.orders : undefined;
  if (!Array.isArray(rows) || rows.length === 0) return { problem: 'no_rows' };
  if (rows.length > MAX_ROWS) return { problem: 'too_many' };
  if (!rows.every(isRecord)) return { problem: 'bad_row' };
  return { rows: rows as Record<string, unknown>[] };
}

const FIELD_PATH = /^[A-Za-z0-9_.[\]]{1,160}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const EXTERNAL_ID = /^[!-~]{1,128}$/;

/** D22: field path and code only; server messages and unsafe values are dropped. */
export function fieldIssues(value: unknown): FieldIssue[] | null {
  if (!Array.isArray(value)) return null;
  const out: FieldIssue[] = [];
  for (const f of value) {
    if (!isRecord(f)) return null;
    if (typeof f.field === 'string' && FIELD_PATH.test(f.field) && typeof f.code === 'string')
      out.push({ field: f.field, code: CODE.test(f.code) ? f.code : 'INVALID' });
  }
  return out;
}

const ROW_KEYS = ['row_no', 'external_order_id', 'outcome', 'order_id', 'error'];
const RESULT_KEYS = ['batch_id', 'source_system', 'created', 'replayed', 'rejected', 'rows'];

function decodeRow(r: unknown, rowNo: number): IngestRow | null {
  if (!hasExactly(r, ROW_KEYS) || r.row_no !== rowNo) return null;
  const id = r.external_order_id;
  if (id !== null && (typeof id !== 'string' || !EXTERNAL_ID.test(id))) return null;
  if (r.outcome === 'REJECTED') {
    const e = r.error;
    if (r.order_id !== null || !hasExactly(e, ['code', 'status', 'message', 'fields'])) return null;
    const fields = fieldIssues(e.fields);
    if (typeof e.code !== 'string' || !CODE.test(e.code) || !fields) return null;
    if (!Number.isSafeInteger(e.status) || (e.status as number) < 400) return null;
    if ((e.status as number) > 499) return null;
    return {
      row_no: rowNo,
      external_order_id: id,
      outcome: 'REJECTED',
      order_id: null,
      error: { code: e.code, status: e.status as number, fields },
    };
  }
  if (r.outcome !== 'CREATED' && r.outcome !== 'REPLAYED') return null;
  if (typeof r.order_id !== 'string' || !UUID.test(r.order_id) || r.error !== null) return null;
  if (id === null) return null;
  return {
    row_no: rowNo,
    external_order_id: id,
    outcome: r.outcome,
    order_id: r.order_id,
    error: null,
  };
}

/** D22: a 200 answer for the batch that was sent, or null when it is off-contract. */
export function decodeIngestion(
  body: unknown,
  source: IngestSource,
  sentRows: number
): { result: IngestResult; correlationId: string } | null {
  if (!hasExactly(body, ['data', 'meta']) || !hasExactly(body.meta, ['correlation_id']))
    return null;
  const correlationId = body.meta.correlation_id;
  const d = body.data;
  if (!safeCorrelation(correlationId) || !hasExactly(d, RESULT_KEYS)) return null;
  if (typeof d.batch_id !== 'string' || !UUID.test(d.batch_id) || d.source_system !== source)
    return null;
  if (!Array.isArray(d.rows) || d.rows.length !== sentRows) return null;
  const rows: IngestRow[] = [];
  for (const [i, raw] of d.rows.entries()) {
    const row = decodeRow(raw, i + 1);
    if (!row) return null;
    rows.push(row);
  }
  const tally = (o: IngestRow['outcome']) => rows.filter((r) => r.outcome === o).length;
  if (d.created !== tally('CREATED') || d.replayed !== tally('REPLAYED')) return null;
  if (d.rejected !== tally('REJECTED')) return null;
  return {
    result: {
      batch_id: d.batch_id,
      source_system: source,
      created: d.created,
      replayed: d.replayed,
      rejected: d.rejected,
      rows,
    },
    correlationId,
  };
}

/** D23: the request-level states. */
export type IngestFailure =
  | 'expired'
  | 'forbidden'
  | 'invalid'
  | 'ingestion_conflict'
  | 'too_large'
  | 'unavailable';

export class IngestError extends Error {
  constructor(
    readonly kind: IngestFailure,
    readonly correlationId: string | null,
    readonly fields: FieldIssue[] = []
  ) {
    super(kind);
    this.name = 'IngestError';
  }
}

const errorCode = (body: unknown) =>
  isRecord(body) && isRecord(body.error) ? body.error.code : undefined;

/** D23: the state an error answer stands for (status 0 is a network failure or timeout). */
export function ingestFailureOf(status: number, body: unknown): IngestFailure {
  if (status === 401) return 'expired';
  if (status === 403) return 'forbidden';
  if (status === 400) return 'invalid';
  if (status === 413) return 'too_large';
  if (status === 409 && errorCode(body) === 'INGESTION_CONFLICT') return 'ingestion_conflict';
  return 'unavailable';
}

/** POST ingestOrders (D20). Rows are sent exactly as loaded; the server judges each one. */
export async function postIngestion(
  token: string,
  source: IngestSource,
  rows: Record<string, unknown>[],
  onExpired: () => void,
  signal: AbortSignal
): Promise<{ result: IngestResult; correlationId: string }> {
  const { status, body, res } = await callApi(
    '/api/v1/orders/ingestions',
    { token, method: 'POST', body: { source_system: source, orders: rows } },
    onExpired,
    signal
  );
  const correlationId = correlationOf(body, res);
  if (status !== 200) {
    const kind = ingestFailureOf(status, body);
    const fields =
      kind === 'invalid' && isRecord(body) && isRecord(body.error)
        ? (fieldIssues(body.error.fields) ?? [])
        : [];
    throw new IngestError(kind, correlationId, fields);
  }
  const decoded = decodeIngestion(body, source, rows.length);
  if (!decoded) throw new IngestError('unavailable', correlationId);
  return decoded;
}

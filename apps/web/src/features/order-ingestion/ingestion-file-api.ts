import { callApi, correlationOf, hasExactly, isRecord, safeCorrelation, UUID } from './http';
import {
  type BatchProblem,
  type FieldIssue,
  fieldIssues,
  type IngestFailure,
  type IngestRow,
  type IngestSource,
  parseBatch,
} from './ingestion-api';

const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const EXTERNAL_ID = /^[!-~]{1,128}$/;
const FILE_ROW_KEYS = [
  'row_no',
  'source_row',
  'external_order_id',
  'outcome',
  'order_id',
  'error',
] as const;
const FILE_RESULT_KEYS = [
  'batch_id',
  'source_system',
  'raw_import_id',
  'created',
  'replayed',
  'rejected',
  'rows',
] as const;

export type FileIngestRow = IngestRow & {
  source_row: number | null;
};

export type FileIngestResult = {
  batch_id: string;
  source_system: IngestSource;
  raw_import_id: string;
  created: number;
  replayed: number;
  rejected: number;
  rows: FileIngestRow[];
};

export type FileIngestFailure = IngestFailure | 'raw_import_not_found';

export class FileIngestError extends Error {
  constructor(
    readonly kind: FileIngestFailure,
    readonly correlationId: string | null,
    readonly fields: FieldIssue[] = []
  ) {
    super(kind);
    this.name = 'FileIngestError';
  }
}

export function validateRawImportId(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return 'Vui lòng nhập mã tệp nguồn (raw_import_id). Chưa gửi gì.';
  if (!UUID.test(trimmed)) return 'Mã tệp nguồn phải là UUID hợp lệ. Chưa gửi gì.';
  return null;
}

export function parseFileBatch(
  text: string
): { rows: Record<string, unknown>[] } | { problem: BatchProblem } {
  return parseBatch(text);
}

const isValidSourceRow = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 && v <= 50_000;

function decodeFileRow(raw: unknown, rowNo: number): FileIngestRow | null {
  if (!hasExactly(raw, FILE_ROW_KEYS) || raw.row_no !== rowNo) return null;
  const sourceRow = raw.source_row;
  if (sourceRow !== null && !isValidSourceRow(sourceRow)) return null;
  const id = raw.external_order_id;
  if (id !== null && (typeof id !== 'string' || !EXTERNAL_ID.test(id))) return null;

  if (raw.outcome === 'REJECTED') {
    const e = raw.error;
    if (raw.order_id !== null || !hasExactly(e, ['code', 'status', 'message', 'fields']))
      return null;
    const fields = fieldIssues(e.fields);
    if (typeof e.code !== 'string' || !CODE.test(e.code) || !fields) return null;
    if (!Number.isSafeInteger(e.status) || (e.status as number) < 400 || (e.status as number) > 499)
      return null;
    return {
      row_no: rowNo,
      source_row: sourceRow,
      external_order_id: id,
      outcome: 'REJECTED',
      order_id: null,
      error: { code: e.code, status: e.status as number, fields },
    };
  }

  if (raw.outcome !== 'CREATED' && raw.outcome !== 'REPLAYED') return null;
  if (sourceRow === null || id === null) return null;
  if (typeof raw.order_id !== 'string' || !UUID.test(raw.order_id) || raw.error !== null)
    return null;
  return {
    row_no: rowNo,
    source_row: sourceRow,
    external_order_id: id,
    outcome: raw.outcome,
    order_id: raw.order_id,
    error: null,
  };
}

/** Strict decoder for POST /api/v1/orders/ingestions/files (OrderIngestionEnvelope with file lineage). */
export function decodeFileIngestion(
  body: unknown,
  source: IngestSource,
  expectedRawImportId: string,
  sentRows: number
): { result: FileIngestResult; correlationId: string } | null {
  if (!hasExactly(body, ['data', 'meta']) || !hasExactly(body.meta, ['correlation_id']))
    return null;
  const correlationId = body.meta.correlation_id;
  const d = body.data;
  if (!safeCorrelation(correlationId) || !hasExactly(d, FILE_RESULT_KEYS)) return null;
  if (
    typeof d.batch_id !== 'string' ||
    !UUID.test(d.batch_id) ||
    d.source_system !== source ||
    d.raw_import_id !== expectedRawImportId
  ) {
    return null;
  }
  if (!Array.isArray(d.rows) || d.rows.length !== sentRows) return null;
  const rows: FileIngestRow[] = [];
  for (const [i, raw] of d.rows.entries()) {
    const row = decodeFileRow(raw, i + 1);
    if (!row) return null;
    rows.push(row);
  }
  const tally = (o: FileIngestRow['outcome']) => rows.filter((r) => r.outcome === o).length;
  if (
    d.created !== tally('CREATED') ||
    d.replayed !== tally('REPLAYED') ||
    d.rejected !== tally('REJECTED')
  ) {
    return null;
  }
  return {
    result: {
      batch_id: d.batch_id,
      source_system: source,
      raw_import_id: d.raw_import_id,
      created: d.created,
      replayed: d.replayed,
      rejected: d.rejected,
      rows,
    },
    correlationId,
  };
}

const errorCode = (body: unknown) =>
  isRecord(body) && isRecord(body.error) ? body.error.code : undefined;

export function fileIngestFailureOf(status: number, body: unknown): FileIngestFailure {
  if (status === 401) return 'expired';
  if (status === 403) return 'forbidden';
  if (status === 404 && errorCode(body) === 'RAW_IMPORT_NOT_FOUND') return 'raw_import_not_found';
  if (status === 400) return 'invalid';
  if (status === 413) return 'too_large';
  if (status === 409 && errorCode(body) === 'INGESTION_CONFLICT') return 'ingestion_conflict';
  return 'unavailable';
}

/** POST /api/v1/orders/ingestions/files (ingestOrderFile, FEAT-SRC-02 A3/B5). */
export async function postFileIngestion(
  token: string,
  source: IngestSource,
  rawImportId: string,
  rows: Record<string, unknown>[],
  onExpired: () => void,
  signal: AbortSignal
): Promise<{ result: FileIngestResult; correlationId: string }> {
  const { status, body, res } = await callApi(
    '/api/v1/orders/ingestions/files',
    {
      token,
      method: 'POST',
      body: { source_system: source, raw_import_id: rawImportId, orders: rows },
    },
    onExpired,
    signal
  );
  const correlationId = correlationOf(body, res);
  if (status !== 200) {
    const kind = fileIngestFailureOf(status, body);
    const fields =
      kind === 'invalid' && isRecord(body) && isRecord(body.error)
        ? (fieldIssues(body.error.fields) ?? [])
        : [];
    throw new FileIngestError(kind, correlationId, fields);
  }
  const decoded = decodeFileIngestion(body, source, rawImportId, rows.length);
  if (!decoded) throw new FileIngestError('unavailable', correlationId);
  return decoded;
}

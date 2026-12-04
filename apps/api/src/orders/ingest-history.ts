import type { Prisma } from '@prisma/client';
import type {
  OrderIngestionBatchSummary,
  OrderIngestionRow,
  OrderIngestionStoredRow,
} from '@shipde/contracts';
import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import type { IngestChannel, IngestSource } from './ingest-input';
import type { OrderScopes } from './order-scope';

/** What a processed batch stores (D26): its identity, actor and counts; the rows come separately. */
export type StoredBatch = {
  batch_id: string;
  merchant_id: string;
  source_system: IngestSource;
  channel: IngestChannel;
  ingested_by: string;
};
export type HistoryQuery = { page: number; page_size: number };
type FieldCode = { field: string; code: string };
type BatchRecord = Prisma.OrderIngestionBatchGetPayload<object>;
type RowRecord = Prisma.OrderIngestionBatchRowGetPayload<object>;

const KEYS = new Set(['page', 'page_size']);
const PAGE = /^[1-9]\d{0,5}$/;

/** A row as stored: codes only, so no server message (or text a message might quote) is kept. */
export function storedRow(row: OrderIngestionRow) {
  const fields: FieldCode[] = (row.error?.fields ?? []).map(({ field, code }) => ({ field, code }));
  return {
    row_no: row.row_no,
    external_order_id: row.external_order_id,
    outcome: row.outcome,
    order_id: row.order_id,
    error_status: row.error?.status ?? null,
    error_code: row.error?.code ?? null,
    error_fields: fields,
  };
}

/**
 * Writes the batch and every row in the caller's ingestion snapshot, after its decisions and audit, so
 * the stored history always matches the response and a rolled-back batch stores nothing.
 */
export async function storeOutcomes(
  tx: Prisma.TransactionClient,
  batch: StoredBatch,
  rows: OrderIngestionRow[]
) {
  const count = (outcome: OrderIngestionRow['outcome']) =>
    rows.filter((row) => row.outcome === outcome).length;
  const { batch_id, merchant_id } = batch;
  await tx.orderIngestionBatch.create({
    data: {
      id: batch_id,
      merchant_id,
      source_system: batch.source_system,
      channel: batch.channel,
      ingested_by: batch.ingested_by,
      row_count: rows.length,
      created_count: count('CREATED'),
      replayed_count: count('REPLAYED'),
      rejected_count: count('REJECTED'),
    },
  });
  await tx.orderIngestionBatchRow.createMany({
    data: rows.map((row) => ({ batch_id, merchant_id, ...storedRow(row) })),
  });
}

export function batchSummary(row: BatchRecord): OrderIngestionBatchSummary {
  return {
    batch_id: row.id,
    source_system: row.source_system as IngestSource,
    channel: row.channel as OrderIngestionBatchSummary['channel'],
    ingested_at: row.ingested_at.toISOString(),
    ingested_by: row.ingested_by,
    row_count: row.row_count,
    created: row.created_count,
    replayed: row.replayed_count,
    rejected: row.rejected_count,
  };
}

function fieldCodes(value: Prisma.JsonValue): FieldCode[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const { field, code } = (item ?? {}) as Record<string, unknown>;
    return typeof field === 'string' && typeof code === 'string' ? [{ field, code }] : [];
  });
}

export function rowOutcome(row: RowRecord): OrderIngestionStoredRow {
  const rejected = row.outcome === 'REJECTED';
  return {
    row_no: row.row_no,
    external_order_id: row.external_order_id,
    outcome: row.outcome as OrderIngestionStoredRow['outcome'],
    order_id: rejected ? null : row.order_id,
    error: rejected
      ? {
          status: row.error_status as number,
          code: row.error_code as string,
          fields: fieldCodes(row.error_fields),
        }
      : null,
  };
}

/**
 * D28: a reader whose scope covers the whole shop reads every batch; anyone else reads only their own,
 * because a batch can mix warehouses and a rejected row has no stored origin to check.
 */
export function readsEveryBatch(scopes: OrderScopes) {
  return scopes.tenantWide || (scopes.branches.all && scopes.warehouses.all);
}

/** GET /orders/ingestions query: unknown, repeated or malformed keys give one 400 that echoes nothing. */
export function historyQuery(raw: Record<string, unknown>): HistoryQuery {
  const errors: CanonicalFieldError[] = [];
  if (Object.keys(raw).some((key) => !KEYS.has(key)))
    errors.push({ field: 'query', code: 'INVALID', message: 'Có tham số không được hỗ trợ' });
  const int = (key: string, fallback: number, max: number) => {
    const value = Object.hasOwn(raw, key) ? raw[key] : undefined;
    if (value === undefined) return fallback;
    if (typeof value === 'string' && PAGE.test(value) && Number(value) <= max) return Number(value);
    errors.push({ field: key, code: 'INVALID', message: `Phải là số nguyên từ 1 đến ${max}` });
    return fallback;
  };
  const query = { page: int('page', 1, 100000), page_size: int('page_size', 20, 50) };
  if (errors.length)
    throw new CanonicalApiException(
      400,
      'VALIDATION_ERROR',
      'Tham số lịch sử nhận đơn không hợp lệ',
      false,
      undefined,
      errors
    );
  return query;
}

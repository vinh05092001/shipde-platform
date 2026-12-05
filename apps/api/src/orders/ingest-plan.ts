import type { Prisma } from '@prisma/client';
import type { IngestSource, RowError, ValidRow } from './ingest-input';
import { orderWritable, type OrderScopes } from './order-scope';

/** An external id this shop already holds (or created earlier in this batch), with its order's origin. */
type Known = {
  payload_hash: string;
  order_id: string;
  branch_id: string | null;
  warehouse_id: string | null;
};
/** Everything a row decision needs, read once inside the batch's snapshot. */
export type IngestContext = {
  known: Map<string, Known>;
  warehouses: Set<string>;
  branches: Set<string>;
  codes: Set<string>;
  /** FILE batches: rows of the batch's file already linked to an order, by row number (D13). */
  fileRows: Set<number>;
};
export type Decision =
  | { kind: 'create' }
  | { kind: 'replay'; order_id: string }
  | { kind: 'reject'; error: RowError };

function reject(status: number, code: string, message: string, field?: string): Decision {
  const fields = field ? [{ field, code: 'NOT_FOUND', message }] : [];
  return { kind: 'reject', error: { status, code, message, fields } };
}

/**
 * Reads the rows a batch can touch, bounded by its size. Every query carries the session shop, and an
 * empty batch of valid rows reads nothing.
 */
export async function loadContext(
  tx: Prisma.TransactionClient,
  merchant_id: string,
  source_system: IngestSource,
  rows: ValidRow[],
  raw_source_file_id: string | null = null
): Promise<IngestContext> {
  const ctx: IngestContext = {
    known: new Map(),
    warehouses: new Set(),
    branches: new Set(),
    codes: new Set(),
    fileRows: new Set(),
  };
  if (!rows.length) return ctx;
  const ids = [...new Set(rows.map((row) => row.external_order_id))];
  const warehouseIds = [...new Set(rows.map((row) => row.input.warehouse_id))];
  const branchIds = [...new Set(rows.flatMap((row) => row.input.branch_id ?? []))];
  const codes = [...new Set(rows.map((row) => row.input.source_order_code))];
  const lineage = await tx.orderIngestion.findMany({
    where: { merchant_id, source_system, external_order_id: { in: ids } },
    select: {
      external_order_id: true,
      payload_hash: true,
      order_id: true,
      order: { select: { branch_id: true, warehouse_id: true } },
    },
    take: ids.length,
  });
  for (const { external_order_id, payload_hash, order_id, order } of lineage)
    ctx.known.set(external_order_id, { payload_hash, order_id, ...order });
  const active = { merchant_id, id: { in: warehouseIds }, status: 'active' };
  for (const { id } of await tx.warehouse.findMany({ where: active, select: { id: true } }))
    ctx.warehouses.add(id);
  if (branchIds.length) {
    const where = { merchant_id, id: { in: branchIds }, status: 'ACTIVE' as const };
    for (const { id } of await tx.branch.findMany({ where, select: { id: true } }))
      ctx.branches.add(id);
  }
  const taken = await tx.order.findMany({
    where: { merchant_id, order_code: { in: codes } },
    select: { order_code: true },
    take: codes.length,
  });
  for (const { order_code } of taken) ctx.codes.add(order_code);
  const fileRows = rows.flatMap((row) => row.source_row ?? []);
  if (raw_source_file_id && fileRows.length) {
    const claimed = await tx.orderIngestion.findMany({
      where: { merchant_id, raw_source_file_id, source_row: { in: fileRows } },
      select: { source_row: true },
      take: fileRows.length,
    });
    for (const { source_row } of claimed) if (source_row !== null) ctx.fileRows.add(source_row);
  }
  return ctx;
}

/**
 * Decides one valid row. A known external id is checked against the stored order's origin (ingestion
 * stores resolved row ids, so they compare directly with granted ids), then replays on the same payload
 * hash or conflicts on another. A new id needs an active origin inside the write scope and a free code.
 */
export function decideRow(ctx: IngestContext, scopes: OrderScopes, row: ValidRow): Decision {
  const at = `orders[${row.row_no - 1}].order`;
  const known = ctx.known.get(row.external_order_id);
  if (known) {
    const { branch_id, warehouse_id } = known;
    if (warehouse_id === null || !orderWritable(scopes, { branch_id, warehouse_id }))
      return reject(403, 'SCOPE_FORBIDDEN', 'Bạn không được nhập đơn cho kho hoặc chi nhánh này');
    if (known.payload_hash === row.payload_hash)
      return { kind: 'replay', order_id: known.order_id };
    return reject(409, 'IDEMPOTENCY_CONFLICT', 'Mã đơn nguồn đã được nhập với nội dung khác');
  }
  const { warehouse_id, branch_id, source_order_code } = row.input;
  if (!ctx.warehouses.has(warehouse_id))
    return reject(
      400,
      'VALIDATION_ERROR',
      'Kho gửi không tồn tại hoặc đã ngừng hoạt động',
      `${at}.warehouse_id`
    );
  if (branch_id !== null && !ctx.branches.has(branch_id))
    return reject(
      400,
      'VALIDATION_ERROR',
      'Chi nhánh không tồn tại hoặc đã ngừng hoạt động',
      `${at}.branch_id`
    );
  if (!orderWritable(scopes, { branch_id, warehouse_id }))
    return reject(403, 'SCOPE_FORBIDDEN', 'Bạn không được nhập đơn cho kho hoặc chi nhánh này');
  // A3, D13: a file row already linked to another external id never becomes a second order.
  if (row.source_row !== null && ctx.fileRows.has(row.source_row))
    return reject(409, 'SOURCE_ROW_CONFLICT', 'Dòng tệp này đã được nhập với mã đơn nguồn khác');
  if (ctx.codes.has(source_order_code))
    return reject(409, 'DUPLICATE_ORDER_CODE', 'Mã đơn đã tồn tại trong cửa hàng');
  return { kind: 'create' };
}

/** A row created in this batch is known to the rows after it: same id replays, same code conflicts. */
export function rememberCreated(ctx: IngestContext, row: ValidRow, order_id: string) {
  const { warehouse_id, branch_id, source_order_code } = row.input;
  ctx.known.set(row.external_order_id, {
    payload_hash: row.payload_hash,
    order_id,
    branch_id,
    warehouse_id,
  });
  ctx.codes.add(source_order_code);
  if (row.source_row !== null) ctx.fileRows.add(row.source_row);
}

import type { Warehouse } from '@shipde/contracts';

/**
 * FEAT-COM-02 B1. The warehouses screen asks `GET /api/v1/warehouses` for one page at a time
 * (A1 policy: page from 1, limit 1..100, sort over name/code/created_at, status filter).
 */
export type WarehouseStatusFilter = 'ALL' | 'active' | 'inactive';
export type WarehouseSort = '' | 'name' | '-name' | 'code' | '-code' | 'created_at' | '-created_at';

export interface WarehouseListQuery {
  page: number;
  limit: number;
  sort: WarehouseSort;
  status: WarehouseStatusFilter;
}

export const PAGE_SIZES = [10, 20, 50] as const;
export const DEFAULT_QUERY: WarehouseListQuery = { page: 1, limit: 20, sort: '', status: 'ALL' };

/** '' keeps the server's own order: default warehouse first, then oldest. */
export const SORT_OPTIONS: { value: WarehouseSort; label: string }[] = [
  { value: '', label: 'Mặc định (kho mặc định trước)' },
  { value: 'name', label: 'Tên kho A → Z' },
  { value: '-name', label: 'Tên kho Z → A' },
  { value: 'code', label: 'Mã kho A → Z' },
  { value: '-code', label: 'Mã kho Z → A' },
  { value: '-created_at', label: 'Mới tạo trước' },
  { value: 'created_at', label: 'Cũ nhất trước' },
];

/** Paging is always explicit, so the server never falls back to returning every row. */
export function warehouseListPath(query: WarehouseListQuery): string {
  const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit) });
  if (query.sort) params.set('sort', query.sort);
  if (query.status !== 'ALL') params.set('status', query.status);
  return `/api/v1/warehouses?${params.toString()}`;
}

export interface WarehousePage {
  rows: Warehouse[];
  total: number;
  page: number;
  limit: number;
}

const count = (value: unknown, min: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min;

/**
 * Accepts only a page that answers the query that was sent: rows are objects with an id, the
 * page and limit echo the request, and no more rows than the limit arrive. Anything else is a
 * broken answer and is shown as an error, never as data.
 */
export function readWarehousePage(body: unknown, sent: WarehouseListQuery): WarehousePage | null {
  if (typeof body !== 'object' || body === null) return null;
  const { data, meta } = body as { data?: unknown; meta?: Record<string, unknown> | null };
  if (!Array.isArray(data) || typeof meta !== 'object' || meta === null) return null;
  const { total, page, limit } = meta;
  if (!count(total, 0) || page !== sent.page || limit !== sent.limit) return null;
  if (data.length > sent.limit || data.length > total) return null;
  const rows = data.filter(
    (row): row is Warehouse =>
      typeof row === 'object' && row !== null && typeof (row as Warehouse).id === 'string'
  );
  if (rows.length !== data.length) return null;
  return { rows, total, page, limit };
}

export const pageCount = (total: number, limit: number): number =>
  Math.max(1, Math.ceil(total / limit));

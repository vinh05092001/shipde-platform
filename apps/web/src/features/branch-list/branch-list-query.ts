import type { Branch } from '@shipde/contracts';

/**
 * FEAT-COM-02 B3. The branches screen asks `GET /api/v1/branches` for one page at a time
 * (A3a policy: page from 1, limit 1..100, sort over name/code/created_at, status ACTIVE/INACTIVE).
 */
export type BranchStatusFilter = 'ALL' | 'ACTIVE' | 'INACTIVE';
export type BranchSort = '' | 'name' | '-name' | 'code' | '-code' | 'created_at' | '-created_at';

export interface BranchListQuery {
  page: number;
  limit: number;
  sort: BranchSort;
  status: BranchStatusFilter;
}

export const PAGE_SIZES = [10, 20, 50] as const;
export const DEFAULT_QUERY: BranchListQuery = { page: 1, limit: 20, sort: '', status: 'ALL' };

/** '' keeps the server's own order: default branch first, then oldest. */
export const SORT_OPTIONS: { value: BranchSort; label: string }[] = [
  { value: '', label: 'Mặc định (chi nhánh mặc định trước)' },
  { value: 'name', label: 'Tên chi nhánh A → Z' },
  { value: '-name', label: 'Tên chi nhánh Z → A' },
  { value: 'code', label: 'Mã chi nhánh A → Z' },
  { value: '-code', label: 'Mã chi nhánh Z → A' },
  { value: '-created_at', label: 'Mới tạo trước' },
  { value: 'created_at', label: 'Cũ nhất trước' },
];

/** Paging is always explicit, so the server never falls back to returning every branch. */
export function branchListPath(query: BranchListQuery): string {
  const params = new URLSearchParams({ page: String(query.page), limit: String(query.limit) });
  if (query.sort) params.set('sort', query.sort);
  if (query.status !== 'ALL') params.set('status', query.status);
  return `/api/v1/branches?${params.toString()}`;
}

export interface BranchPage {
  rows: Branch[];
  canEdit: boolean;
  total: number;
  page: number;
  limit: number;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string';
const isOptionalText = (value: unknown): value is string | null => value === null || isText(value);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => isText(value) && UUID.test(value);
const count = (value: unknown, min: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min;

/** Rebuilds one row from the contract fields only; a row off the contract fails the page. */
function readBranch(row: unknown): Branch | null {
  if (!isObject(row)) return null;
  const { id, merchant_id, name, code, address, phone, is_default, status } = row;
  const { created_at, updated_at } = row;
  if (![id, merchant_id, name, code, created_at, updated_at].every(isText)) return null;
  if (!isUuid(id) || !isUuid(merchant_id)) return null;
  if (!isOptionalText(address ?? null) || !isOptionalText(phone ?? null)) return null;
  if (typeof is_default !== 'boolean' || (status !== 'ACTIVE' && status !== 'INACTIVE')) {
    return null;
  }
  return {
    id: id as string,
    merchant_id: merchant_id as string,
    name: name as string,
    code: code as string,
    address: (address ?? null) as string | null,
    phone: (phone ?? null) as string | null,
    is_default,
    status,
    created_at: created_at as string,
    updated_at: updated_at as string,
  };
}

/**
 * Accepts only a page that answers the query that was sent: `success` is true, `can_edit` is a
 * boolean, `meta.correlation_id` is present, every row is a branch with UUID ids, the row count
 * matches the offset into `meta.total`, page and limit echo the request and no more rows than the
 * limit arrive. Anything else is a broken answer and is shown as an error, never as data.
 */
export function readBranchPage(body: unknown, sent: BranchListQuery): BranchPage | null {
  if (!isObject(body) || body.success !== true) return null;
  const { data, meta } = body;
  if (!isObject(data) || !isObject(meta) || !Array.isArray(data.branches)) return null;
  if (typeof data.can_edit !== 'boolean') return null;
  if (!isText(meta.correlation_id) || meta.correlation_id === '') return null;
  const { total, page, limit } = meta;
  if (!count(total, 0) || page !== sent.page || limit !== sent.limit) return null;
  // The row count must match the offset: a full page before the last, the remainder on it,
  // none past it.
  const expected = Math.min(sent.limit, Math.max(0, total - (sent.page - 1) * sent.limit));
  if (data.branches.length !== expected) return null;
  const rows: Branch[] = [];
  for (const raw of data.branches) {
    const row = readBranch(raw);
    if (!row) return null;
    rows.push(row);
  }
  return { rows, canEdit: data.can_edit, total, page: sent.page, limit: sent.limit };
}

/** The API accepts page 1..10,000 (`MAX_LIST_PAGE`), so no later page is ever offered. */
export const MAX_PAGE = 10_000;

export const pageCount = (total: number, limit: number): number =>
  Math.min(MAX_PAGE, Math.max(1, Math.ceil(total / limit)));

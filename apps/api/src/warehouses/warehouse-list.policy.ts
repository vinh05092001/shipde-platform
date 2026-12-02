import type { Prisma } from '@prisma/client';
import type { ListPolicy, ListQuery, SortDirection } from '../lists/list-query';

/**
 * FEAT-COM-02 A1 list policy for GET /api/v1/warehouses. Paging applies only when the caller sends
 * `page` or `limit`; a caller sending neither keeps receiving every authorized warehouse.
 */
export const WAREHOUSE_LIST_POLICY = {
  defaultLimit: 20,
  maxLimit: 100,
  sortFields: ['name', 'code', 'created_at'],
  filters: { status: ['active', 'inactive'] },
} as const satisfies ListPolicy<'name' | 'code' | 'created_at', 'status'>;

export type WarehouseListQuery = ListQuery<
  (typeof WAREHOUSE_LIST_POLICY.sortFields)[number],
  keyof typeof WAREHOUSE_LIST_POLICY.filters
>;

/** Order used before FEAT-COM-02 when no sort is requested: default warehouse first, then oldest. */
export const WAREHOUSE_FALLBACK_ORDER: Record<string, SortDirection>[] = [
  { is_default: 'desc' },
  { created_at: 'asc' },
];

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;

/**
 * A scope entry is a warehouse ID or code. Only canonical lowercase UUIDs are compared with the uuid `id`
 * column (PostgreSQL compares UUIDs case-insensitively, `hasWarehouseAccess` does not), so a code such
 * as `WH-HCM` or an uppercase UUID-shaped code never matches another warehouse by id. Every entry still
 * matches `code`, as in `hasWarehouseAccess`, because a code may itself look like a UUID.
 */
export function warehouseScopeMatch(scopes: string[]): Prisma.WarehouseWhereInput[] {
  const ids = scopes.filter((s) => UUID.test(s));
  return [...(ids.length > 0 ? [{ id: { in: ids } }] : []), { code: { in: scopes } }];
}

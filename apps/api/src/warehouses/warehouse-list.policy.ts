import type { ListPolicy, ListQuery, SortDirection } from '../lists/list-query';

/**
 * FEAT-COM-02 A1 list policy for GET /api/v1/warehouses. The default page holds the maximum so a
 * caller that sends no parameters keeps receiving every authorized warehouse of a typical shop.
 */
export const WAREHOUSE_LIST_POLICY = {
  defaultLimit: 100,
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

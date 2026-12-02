import type { Prisma } from '@prisma/client';
import type { ListPolicy, ListQuery, SortDirection } from '../lists/list-query';

/**
 * FEAT-COM-02 A3a list policy for GET /api/v1/branches. Paging applies only when the caller sends
 * `page` or `limit`; a caller sending neither keeps receiving every authorized branch. The status
 * filter keeps the upper-case values the branch list already accepted.
 */
export const BRANCH_LIST_POLICY = {
  defaultLimit: 20,
  maxLimit: 100,
  sortFields: ['name', 'code', 'created_at'],
  filters: { status: ['ACTIVE', 'INACTIVE'] },
} as const satisfies ListPolicy<'name' | 'code' | 'created_at', 'status'>;

export type BranchListQuery = ListQuery<
  (typeof BRANCH_LIST_POLICY.sortFields)[number],
  keyof typeof BRANCH_LIST_POLICY.filters
>;

/** Order used before FEAT-COM-02 when no sort is requested: default branch first, then oldest. */
export const BRANCH_FALLBACK_ORDER: Record<string, SortDirection>[] = [
  { is_default: 'desc' },
  { created_at: 'asc' },
];

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;

/**
 * A store scope entry is a branch ID or code, as in `checkActorBranchScope`, which compares both
 * exactly. Only canonical lower-case UUIDs are compared with the uuid `id` column (PostgreSQL
 * compares UUIDs case-insensitively), and every entry is compared with `code`, so the list and
 * the branch detail grant the same branches.
 */
export function branchScopeMatch(scopes: string[]): Prisma.BranchWhereInput[] {
  const ids = scopes.filter((s) => UUID.test(s));
  return [...(ids.length > 0 ? [{ id: { in: ids } }] : []), { code: { in: scopes } }];
}

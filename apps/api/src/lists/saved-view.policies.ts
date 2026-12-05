import { CanonicalApiException } from '../auth/auth.service';
import { branchReadPermissions } from '../branches/activity/activity.service';
import { BRANCH_LIST_POLICY } from '../branches/branch-list.policy';
import { parseUserListQuery, USER_LIST_POLICY } from '../users/user-list.policy';
import { WAREHOUSE_LIST_POLICY } from '../warehouses/warehouse-list.policy';
import type { ListPolicy } from './list-query';

/** A list that supports saved views: its query policy and the columns its table may show. */
export interface SavedViewList {
  key: string;
  policy: ListPolicy<string, string>;
  columns: readonly string[];
  readPermissions?: readonly string[];
  extraQueryKeys?: readonly string[];
  validateQuery?: (query: Record<string, string>) => unknown;
}

/**
 * FEAT-COM-02 D14: list key -> policy and column allowlist. A Map, so a key such as `__proto__` or
 * `constructor` never resolves to an inherited property. The migration's CHECK holds the same keys.
 */
export const SAVED_VIEW_LISTS: ReadonlyMap<string, SavedViewList> = new Map([
  [
    'warehouses',
    {
      key: 'warehouses',
      policy: WAREHOUSE_LIST_POLICY,
      // Fields of the warehouse list DTO (WarehousesService.formatWarehouse) that a table shows.
      columns: [
        'name',
        'code',
        'status',
        'is_default',
        'contact_name',
        'contact_phone',
        'address_line',
        'district',
        'city',
        'created_at',
        'updated_at',
      ],
    },
  ],
  [
    'branches',
    {
      key: 'branches',
      policy: BRANCH_LIST_POLICY,
      readPermissions: branchReadPermissions,
      columns: ['name', 'code', 'status', 'is_default', 'phone', 'address', 'created_at'],
    },
  ],
  [
    'users',
    {
      key: 'users',
      policy: USER_LIST_POLICY,
      readPermissions: ['iam:manage_users'],
      extraQueryKeys: ['search'],
      validateQuery: parseUserListQuery,
      columns: [
        'full_name',
        'email',
        'role',
        'status',
        'store_scopes',
        'warehouse_scopes',
        'carrier_account_scopes',
        'last_active_at',
        'created_at',
      ],
    },
  ],
]);

export function viewNotFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy chế độ xem đã lưu');
}

/** An unknown list key is the same 404 as a missing view: the key is never echoed. */
export function savedViewList(key: unknown): SavedViewList {
  const list = typeof key === 'string' ? SAVED_VIEW_LISTS.get(key) : undefined;
  return list ?? viewNotFound();
}

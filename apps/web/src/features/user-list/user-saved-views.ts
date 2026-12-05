import type { SavedListViewCreate, UserListItem } from '@shipde/contracts';
import type { SavedViewsConfig } from '@/features/saved-list-views/SavedViews';
import { createViewDecoder, isRecord } from '@/features/saved-list-views/view-codec';
import {
  DEFAULT_QUERY,
  MAX_PAGE,
  ROLE_FILTER_OPTIONS,
  SORT_OPTIONS,
  STATUS_FILTER_OPTIONS,
  isSearchTooLong,
  userListPath,
  type UserListQuery,
} from './user-list-query';

export const USER_COLUMN_LABELS = {
  full_name: 'Họ tên',
  email: 'Email',
  role: 'Vai trò chính',
  store_scopes: 'Phạm Vi Chi Nhánh',
  warehouse_scopes: 'Phạm Vi Kho Hàng',
  carrier_account_scopes: 'Phạm Vi TK Vận Chuyển',
  last_active_at: 'Đăng nhập gần nhất',
  status: 'Trạng thái',
  created_at: 'Ngày tạo',
} satisfies Partial<Record<keyof UserListItem, string>>;

export type UserColumn = keyof typeof USER_COLUMN_LABELS;
const queryKeys = ['page', 'limit', 'sort', 'role', 'status', 'search'];

function readQuery(value: unknown): UserListQuery | null {
  if (!isRecord(value) || Object.keys(value).some((key) => !queryKeys.includes(key))) return null;
  const {
    page = String(DEFAULT_QUERY.page),
    limit = String(DEFAULT_QUERY.limit),
    sort = '',
    role = 'ALL',
    status = 'ALL',
    search = '',
  } = value;
  if (typeof page !== 'string' || !/^[1-9]\d*$/.test(page) || Number(page) > MAX_PAGE) return null;
  if (typeof limit !== 'string' || !/^[1-9]\d*$/.test(limit) || Number(limit) > 100) return null;
  const order = SORT_OPTIONS.find((option) => option.value === sort);
  const roleFilter = ROLE_FILTER_OPTIONS.find((option) => option.value === role);
  const statusFilter = STATUS_FILTER_OPTIONS.find((option) => option.value === status);
  if (
    !order ||
    !roleFilter ||
    !statusFilter ||
    typeof search !== 'string' ||
    isSearchTooLong(search)
  )
    return null;
  return {
    page: Number(page),
    limit: Number(limit),
    sort: order.value,
    role: roleFilter.value,
    status: statusFilter.value,
    search: search.trim(),
  };
}

function input(name: string, query: UserListQuery, columns: UserColumn[]): SavedListViewCreate {
  const params = new URLSearchParams(userListPath(query).split('?')[1]);
  return { name: name.trim().normalize('NFC'), query: Object.fromEntries(params), columns };
}

export const userSavedViews: SavedViewsConfig<UserListQuery, UserColumn> = {
  path: '/api/v1/lists/users/views',
  labels: USER_COLUMN_LABELS,
  initialColumns: [
    'full_name',
    'email',
    'role',
    'store_scopes',
    'warehouse_scopes',
    'carrier_account_scopes',
    'last_active_at',
    'status',
  ],
  ...createViewDecoder('users', USER_COLUMN_LABELS, readQuery),
  input,
};

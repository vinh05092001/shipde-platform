import type { UserListItem } from '@shipde/contracts';

/**
 * FEAT-COM-02 B4. The users screen asks `GET /api/v1/users` for one page at a time
 * (A3b policy: page 1..10000, limit 1..100, sort over full_name/email/created_at,
 * role over OWNER/OPS_CSKH/WAREHOUSE/ACCOUNTANT, status over the 5 canonical values,
 * and trimmed search up to 100 Unicode code points).
 */
export type UserRoleValue = 'OWNER' | 'OPS_CSKH' | 'WAREHOUSE' | 'ACCOUNTANT';
export type UserRoleFilter = 'ALL' | UserRoleValue;
export type UserStatusValue =
  | 'ACTIVE'
  | 'SUSPENDED'
  | 'DISABLED'
  | 'PENDING_VERIFICATION'
  | 'INVITED';
export type UserStatusFilter = 'ALL' | UserStatusValue;
export type UserSort =
  | ''
  | 'full_name'
  | '-full_name'
  | 'email'
  | '-email'
  | 'created_at'
  | '-created_at';

export interface UserListQuery {
  page: number;
  limit: number;
  sort: UserSort;
  role: UserRoleFilter;
  status: UserStatusFilter;
  search: string;
}

export const PAGE_SIZES = [10, 20, 50] as const;

/** The API refuses any page above this (apps/api/src/lists/list-query.ts MAX_LIST_PAGE). */
export const MAX_PAGE = 10_000;

/** The API refuses searches longer than 100 Unicode code points after trimming (Slice A3b D15). */
export const MAX_SEARCH_LENGTH = 100;

export const DEFAULT_QUERY: UserListQuery = {
  page: 1,
  limit: 20,
  sort: '',
  role: 'ALL',
  status: 'ALL',
  search: '',
};

/** Canonical API roles for filtering; legacy STORE_MANAGER is not a stored RoleEnum value. */
export const ROLE_FILTER_OPTIONS: readonly { value: UserRoleFilter; label: string }[] = [
  { value: 'ALL', label: 'Tất cả vai trò' },
  { value: 'OWNER', label: 'Chủ Shop (Owner)' },
  { value: 'OPS_CSKH', label: 'CSKH / Vận hành' },
  { value: 'ACCOUNTANT', label: 'Kế toán' },
  { value: 'WAREHOUSE', label: 'Thủ kho' },
];

export const EDIT_ROLE_OPTIONS: readonly { value: UserRoleValue; label: string }[] = [
  { value: 'OWNER', label: 'Chủ shop (Toàn quyền)' },
  { value: 'OPS_CSKH', label: 'CSKH / Vận hành (Tạo đơn & xử lý sự cố)' },
  { value: 'ACCOUNTANT', label: 'Kế toán đối soát (2 lớp duyệt)' },
  { value: 'WAREHOUSE', label: 'Thủ kho (Xuất nhập kho, quét hoàn)' },
];

export const USER_ROLE_LABELS: Readonly<Record<string, string>> = {
  OWNER: 'Chủ Shop (Owner)',
  OPS_CSKH: 'CSKH / Vận hành',
  ACCOUNTANT: 'Kế toán',
  WAREHOUSE: 'Thủ kho',
  // Listed on /settings/roles; not assignable as a base role through the users API.
  FINANCE: 'Tài chính phê duyệt',
};

/** Displays a canonical Vietnamese label (or custom role name when present), never legacy STORE_MANAGER. */
export function userRoleLabel(role: string, customRoleName?: string | null): string {
  if (customRoleName && customRoleName.trim().length > 0) {
    return customRoleName.trim();
  }
  return Object.hasOwn(USER_ROLE_LABELS, role) ? USER_ROLE_LABELS[role] : role;
}

export const STATUS_FILTER_OPTIONS: readonly { value: UserStatusFilter; label: string }[] = [
  { value: 'ALL', label: 'Tất cả trạng thái' },
  { value: 'ACTIVE', label: 'Hoạt động' },
  { value: 'SUSPENDED', label: 'Tạm ngưng' },
  { value: 'DISABLED', label: 'Vô hiệu hóa' },
  { value: 'PENDING_VERIFICATION', label: 'Chờ xác thực' },
  { value: 'INVITED', label: 'Đã mời' },
];

/** '' keeps the server's own order: newest user first (created_at desc, id asc). */
export const SORT_OPTIONS: readonly { value: UserSort; label: string }[] = [
  { value: '', label: 'Mặc định (mới nhất trước)' },
  { value: 'full_name', label: 'Họ tên A → Z' },
  { value: '-full_name', label: 'Họ tên Z → A' },
  { value: 'email', label: 'Email A → Z' },
  { value: '-email', label: 'Email Z → A' },
  { value: '-created_at', label: 'Mới tạo trước' },
  { value: 'created_at', label: 'Cũ nhất trước' },
];

const VALID_STATUSES = new Set<string>([
  'ACTIVE',
  'SUSPENDED',
  'DISABLED',
  'PENDING_VERIFICATION',
  'INVITED',
]);

export function searchCodePoints(value: string): number {
  return [...value.trim()].length;
}

export function isSearchTooLong(value: string): boolean {
  return searchCodePoints(value) > MAX_SEARCH_LENGTH;
}

/** Paging is always explicit (`page` and `limit`), and only supported query params are sent. */
export function userListPath(query: UserListQuery): string {
  const params = new URLSearchParams({
    page: String(query.page),
    limit: String(query.limit),
  });
  if (query.sort) params.set('sort', query.sort);
  if (query.role !== 'ALL') params.set('role', query.role);
  if (query.status !== 'ALL') params.set('status', query.status);
  const trimmedSearch = query.search.trim();
  if (trimmedSearch.length > 0 && [...trimmedSearch].length <= MAX_SEARCH_LENGTH) {
    params.set('search', trimmedSearch);
  }
  return `/api/v1/users?${params.toString()}`;
}

export interface UserPage {
  rows: UserListItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string';
const isOptionalText = (value: unknown): value is string | null | undefined =>
  value === undefined || value === null || isText(value);
const count = (value: unknown, min: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => isText(value) && UUID.test(value);
const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(isText);

const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,9})?(Z|[+-](\d{2}):(\d{2}))$/;

/** Strict RFC 3339: a real calendar day (leap years included), never one Date.parse rolls over. */
function isDateTime(value: unknown): value is string {
  const match = isText(value) ? DATE_TIME.exec(value) : null;
  if (!match) return false;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  const offsetOk = match[8] === 'Z' || (Number(match[9]) < 24 && Number(match[10]) < 60);
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth &&
    hour < 24 &&
    minute < 60 &&
    second < 60 &&
    offsetOk
  );
}

/** Rebuilds one user row from the OpenAPI UserListItem fields only; off-contract rows fail the page. */
function readUserRow(row: unknown): UserListItem | null {
  if (!isObject(row)) return null;
  const {
    id,
    full_name,
    email,
    phone,
    role,
    custom_role_id,
    custom_role,
    status,
    store_scopes,
    warehouse_scopes,
    carrier_account_scopes,
    created_at,
    last_active_at,
  } = row;
  if (!isUuid(id) || !isText(full_name) || !isText(role) || role.length === 0) return null;
  if (!isOptionalText(email) || !isOptionalText(phone)) return null;
  if (custom_role_id !== undefined && custom_role_id !== null && !isUuid(custom_role_id)) {
    return null;
  }
  let parsedCustomRole: { id: string; name: string } | null | undefined = undefined;
  if (custom_role !== undefined) {
    if (custom_role === null) {
      parsedCustomRole = null;
    } else if (isObject(custom_role) && isUuid(custom_role.id) && isText(custom_role.name)) {
      parsedCustomRole = { id: custom_role.id, name: custom_role.name };
    } else {
      return null;
    }
  }
  if (!isText(status)) return null;
  const normalizedStatus = status.toUpperCase();
  if (!VALID_STATUSES.has(normalizedStatus)) return null;
  if (
    !isStringArray(store_scopes) ||
    !isStringArray(warehouse_scopes) ||
    !isStringArray(carrier_account_scopes)
  ) {
    return null;
  }
  if (!isDateTime(created_at)) return null;
  if (last_active_at !== undefined && last_active_at !== null && !isDateTime(last_active_at)) {
    return null;
  }
  return {
    id,
    full_name,
    email: email ?? null,
    phone: phone ?? null,
    role,
    ...(custom_role_id !== undefined ? { custom_role_id } : {}),
    ...(parsedCustomRole !== undefined ? { custom_role: parsedCustomRole } : {}),
    status: normalizedStatus,
    store_scopes: [...store_scopes],
    warehouse_scopes: [...warehouse_scopes],
    carrier_account_scopes: [...carrier_account_scopes],
    created_at,
    last_active_at: last_active_at ?? null,
  };
}

/** How many rows page `page` of `total` holds at `limit`: 0 past the last page. */
const rowsOnPage = (total: number, page: number, limit: number): number =>
  Math.max(0, Math.min(limit, total - (page - 1) * limit));

/**
 * Accepts only a `ListUsersResponse` that matches the query sent: `meta.correlation_id` is present,
 * `meta.page` and `meta.limit` echo the request, `meta.total` and `meta.total_pages` agree, the
 * row count matches the offset into `meta.total`, and every row matches `UserListItem`.
 * Anything else is rejected as an error, never rendered as data.
 */
export function readUserPage(body: unknown, sent: UserListQuery): UserPage | null {
  if (!isObject(body)) return null;
  const { data, meta } = body;
  if (!Array.isArray(data) || !isObject(meta)) return null;
  if (!isText(meta.correlation_id) || meta.correlation_id === '') return null;
  const { total, page, limit, total_pages } = meta;
  if (!count(total, 0) || page !== sent.page || limit !== sent.limit) return null;
  const expectedTotalPages = Math.max(1, Math.ceil(total / sent.limit));
  if (!count(total_pages, 1) || total_pages !== expectedTotalPages) return null;
  if (data.length !== rowsOnPage(total, sent.page, sent.limit)) return null;
  const rows: UserListItem[] = [];
  for (const raw of data) {
    const row = readUserRow(raw);
    if (!row) return null;
    rows.push(row);
  }
  return { rows, total, page: sent.page, limit: sent.limit, totalPages: expectedTotalPages };
}

/** Pages the API will serve: at least 1, never above MAX_PAGE. */
export const pageCount = (total: number, limit: number): number =>
  Math.min(MAX_PAGE, Math.max(1, Math.ceil(total / limit)));

export function hasActiveUserFilters(query: UserListQuery): boolean {
  return query.role !== 'ALL' || query.status !== 'ALL' || query.search.trim().length > 0;
}

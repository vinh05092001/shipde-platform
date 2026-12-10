import type { Branch, SavedListViewCreate } from '@shipde/contracts';
import type { SavedViewsConfig } from '@/features/saved-list-views/SavedViews';
import { createViewDecoder, isRecord } from '@/features/saved-list-views/view-codec';
import {
  branchListPath,
  DEFAULT_QUERY,
  MAX_PAGE,
  SORT_OPTIONS,
  type BranchListQuery,
} from './branch-list-query';

export const BRANCH_COLUMN_LABELS = {
  name: 'Tên chi nhánh',
  code: 'Mã chi nhánh',
  status: 'Trạng thái',
  is_default: 'Chi nhánh mặc định',
  phone: 'Số điện thoại',
  address: 'Địa chỉ',
  created_at: 'Ngày tạo',
} satisfies Partial<Record<keyof Branch, string>>;

export type BranchColumn = keyof typeof BRANCH_COLUMN_LABELS;

const allowedQuery = ['page', 'limit', 'sort', 'status'];
function readQuery(value: unknown): BranchListQuery | null {
  if (!isRecord(value) || Object.keys(value).some((key) => !allowedQuery.includes(key)))
    return null;
  const {
    page = String(DEFAULT_QUERY.page),
    limit = String(DEFAULT_QUERY.limit),
    sort = '',
    status,
  } = value;
  if (typeof page !== 'string' || !/^[1-9]\d*$/.test(page) || Number(page) > MAX_PAGE) return null;
  if (typeof limit !== 'string' || !/^[1-9]\d*$/.test(limit) || Number(limit) > 100) return null;
  const option = SORT_OPTIONS.find((entry) => entry.value === sort);
  if (!option || (status !== undefined && status !== 'ACTIVE' && status !== 'INACTIVE'))
    return null;
  return { page: Number(page), limit: Number(limit), sort: option.value, status: status ?? 'ALL' };
}

function input(name: string, query: BranchListQuery, columns: BranchColumn[]): SavedListViewCreate {
  const params = new URLSearchParams(branchListPath(query).split('?')[1]);
  return { name: name.trim().normalize('NFC'), query: Object.fromEntries(params), columns };
}

export const branchSavedViews: SavedViewsConfig<BranchListQuery, BranchColumn> = {
  path: '/api/v1/lists/branches/views',
  labels: BRANCH_COLUMN_LABELS,
  initialColumns: ['name', 'code', 'status', 'is_default', 'phone', 'address'],
  ...createViewDecoder('branches', BRANCH_COLUMN_LABELS, readQuery),
  input,
};

const date = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

export function branchColumnValue(branch: Branch, column: BranchColumn) {
  switch (column) {
    case 'status':
      return branch.status === 'ACTIVE' ? 'Đang hoạt động' : 'Tạm ngưng';
    case 'is_default':
      return branch.is_default ? 'Có' : 'Không';
    case 'created_at':
      return date.format(new Date(branch.created_at));
    default:
      return branch[column] || 'Chưa cập nhật';
  }
}

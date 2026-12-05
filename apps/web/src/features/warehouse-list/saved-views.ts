import type { SavedListView, SavedListViewCreate, Warehouse } from '@shipde/contracts';
import { DEFAULT_QUERY, MAX_PAGE, SORT_OPTIONS, type WarehouseListQuery } from './list-query';

export const SAVED_VIEWS_PATH = '/api/v1/lists/warehouses/views';

export const COLUMN_LABELS = {
  name: 'Tên kho',
  code: 'Mã kho',
  status: 'Trạng thái',
  is_default: 'Kho mặc định',
  contact_name: 'Người liên hệ',
  contact_phone: 'Số điện thoại',
  address_line: 'Địa chỉ lấy hàng',
  district: 'Quận/huyện',
  city: 'Tỉnh/thành phố',
  created_at: 'Ngày tạo',
  updated_at: 'Ngày cập nhật',
} satisfies Partial<Record<keyof Warehouse, string>>;

export type WarehouseColumn = keyof typeof COLUMN_LABELS;
export const WAREHOUSE_COLUMNS = Object.keys(COLUMN_LABELS) as WarehouseColumn[];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type WarehouseSavedView = Pick<SavedListView, 'id' | 'name'> & {
  query: WarehouseListQuery;
  columns: WarehouseColumn[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function readQuery(value: unknown): WarehouseListQuery | null {
  if (!isRecord(value)) return null;
  const {
    page = String(DEFAULT_QUERY.page),
    limit = String(DEFAULT_QUERY.limit),
    sort = '',
    status,
  } = value;
  const option = SORT_OPTIONS.find((entry) => entry.value === sort);
  if (typeof page !== 'string' || typeof limit !== 'string' || !option) return null;
  if (!/^\d+$/.test(page) || !/^\d+$/.test(limit)) return null;
  const pageNumber = Number(page);
  const pageSize = Number(limit);
  if (pageNumber < 1 || pageNumber > MAX_PAGE || pageSize < 1 || pageSize > 100) return null;
  if (status !== undefined && status !== 'active' && status !== 'inactive') return null;
  return { page: pageNumber, limit: pageSize, sort: option.value, status: status ?? 'ALL' };
}

function isColumn(value: unknown): value is WarehouseColumn {
  return typeof value === 'string' && Object.hasOwn(COLUMN_LABELS, value);
}

function readView(value: unknown): WarehouseSavedView | null {
  if (!isRecord(value) || value.list_key !== 'warehouses') return null;
  const { id, name, columns } = value;
  if (typeof id !== 'string' || !UUID.test(id) || typeof name !== 'string' || !name.trim())
    return null;
  if (!Array.isArray(columns) || !columns.length || !columns.every(isColumn)) return null;
  if (new Set(columns).size !== columns.length) return null;
  const query = readQuery(value.query);
  return query ? { id, name, query, columns } : null;
}

export function readSavedView(body: unknown): WarehouseSavedView | null {
  return isRecord(body) ? readView(body.data) : null;
}

export function readSavedViews(body: unknown): WarehouseSavedView[] | null {
  if (!isRecord(body) || !Array.isArray(body.data)) return null;
  const views = body.data.map(readView);
  return views.every((view) => view !== null) ? views : null;
}

export function savedViewInput(
  name: string,
  current: WarehouseListQuery,
  columns: WarehouseColumn[]
): SavedListViewCreate {
  const query: Record<string, string> = {
    page: String(current.page),
    limit: String(current.limit),
  };
  if (current.sort) query.sort = current.sort;
  if (current.status !== 'ALL') query.status = current.status;
  return { name: name.trim().normalize('NFC'), query, columns };
}

const DATE_FORMAT = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'medium',
  timeZone: 'Asia/Ho_Chi_Minh',
});

export function warehouseColumnValue(warehouse: Warehouse, column: WarehouseColumn): string {
  switch (column) {
    case 'status':
      return warehouse.status === 'active' ? 'Đang hoạt động' : 'Tạm ngưng';
    case 'is_default':
      return warehouse.is_default ? 'Có' : 'Không';
    case 'created_at':
    case 'updated_at':
      return DATE_FORMAT.format(new Date(warehouse[column]));
    default:
      return warehouse[column];
  }
}

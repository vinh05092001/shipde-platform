import type { ExportResource, ExportJobStatus } from '@shipde/contracts';

export const resourceLabels = {
  users: 'Người dùng',
  warehouses: 'Kho hàng',
  audit_logs: 'Nhật ký kiểm toán',
} satisfies Record<ExportResource, string>;

export const statusLabels = {
  pending: 'Chờ xử lý',
  processing: 'Đang xử lý',
  completed: 'Hoàn tất',
  failed: 'Thất bại',
} satisfies Record<ExportJobStatus, string>;

export interface ExportHistoryItem {
  id: string;
  resource: ExportResource;
  status: ExportJobStatus;
  createdAt: string;
  succeeded: number;
  failed: number;
  filename?: string;
  downloadable: boolean;
}

export interface ExportHistoryPage {
  items: ExportHistoryItem[];
  nextCursor: string | null;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function enumValue<T extends string>(value: unknown, labels: Record<T, string>): value is T {
  return typeof value === 'string' && Object.hasOwn(labels, value);
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function decodeItem(value: unknown): ExportHistoryItem | null {
  const row = record(value);
  if (!row) return null;
  const { id, resource, status, created_at, succeeded_rows, failed_rows, file_name } = row;
  if (
    typeof id !== 'string' ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ||
    !enumValue(resource, resourceLabels) ||
    !enumValue(status, statusLabels) ||
    row.format !== 'csv' ||
    typeof created_at !== 'string' ||
    !Number.isFinite(Date.parse(created_at)) ||
    !count(succeeded_rows) ||
    !count(failed_rows)
  )
    return null;

  return {
    id,
    resource,
    status,
    createdAt: created_at,
    succeeded: succeeded_rows,
    failed: failed_rows,
    filename: typeof file_name === 'string' ? file_name : undefined,
    downloadable: status === 'completed' && row.download_url === `/api/v1/exports/${id}/download`,
  };
}

/** Only display fields are retained; the server URL is never used to make a request. */
export function decodeExportHistory(body: unknown): ExportHistoryPage | null {
  const data = record(record(body)?.data);
  if (!data || !Array.isArray(data.items)) return null;
  const cursor = data.next_cursor;
  if (cursor !== null && (typeof cursor !== 'string' || !cursor)) return null;
  const items: ExportHistoryItem[] = [];
  for (const value of data.items) {
    const item = decodeItem(value);
    if (!item) return null;
    items.push(item);
  }
  return { items, nextCursor: cursor };
}

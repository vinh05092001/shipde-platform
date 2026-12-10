import { sessionFetch as fetch } from '@/lib/session-transport';
import type { BulkActionResponseData, BulkEntityType, BulkActionType } from '@shipde/contracts';
import { validExportCsv } from './export-csv';

export type ShopEntity = Extract<BulkEntityType, 'branches' | 'warehouses'>;
export type StatusAction = Extract<BulkActionType, 'activate' | 'deactivate' | 'export_csv'>;
export interface StatusCommand {
  entity: ShopEntity;
  action: StatusAction;
  ids: string[];
  key: string;
}

export function submitStatus(command: StatusCommand, token: string) {
  const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
  return fetch(base + '/api/v1/bulk-actions', {
    method: 'POST',
    cache: 'no-store',
    signal: AbortSignal.timeout(60_000),
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      'Idempotency-Key': command.key,
    },
    body: JSON.stringify({
      entity_type: command.entity,
      action: command.action,
      ids: command.ids,
      ...(command.action === 'deactivate' && { confirm: true }),
    }),
  });
}

// Accept a retry list only when every submitted ID has one consistent, reported outcome.
export function readOutcome(body: unknown, command: StatusCommand): BulkActionResponseData | null {
  const data = (body as { data?: BulkActionResponseData } | null)?.data;
  if (
    !data ||
    data.entity_type !== command.entity ||
    data.action !== command.action ||
    !Array.isArray(data.results) ||
    !Array.isArray(data.succeeded_ids) ||
    !Array.isArray(data.failed_ids)
  )
    return null;
  const successes = new Set(data.succeeded_ids);
  const failures = new Set(data.failed_ids);
  const remaining = new Set(command.ids);
  if (
    data.success_count !== successes.size ||
    data.failure_count !== failures.size ||
    data.total_count !== remaining.size ||
    data.total_count !== successes.size + failures.size ||
    successes.size !== data.succeeded_ids.length ||
    failures.size !== data.failed_ids.length ||
    data.is_partial_failure !== (successes.size > 0 && failures.size > 0)
  )
    return null;
  for (const item of data.results) {
    if (!item || !remaining.delete(item.id)) return null;
    if (item.status === 'SUCCEEDED' && successes.has(item.id) && !failures.has(item.id)) continue;
    if (
      item.status === 'FAILED' &&
      failures.has(item.id) &&
      !successes.has(item.id) &&
      typeof item.error?.code === 'string'
    )
      continue;
    return null;
  }
  if (
    remaining.size ||
    (command.action === 'export_csv' &&
      !validExportCsv(data.csv, command.entity, data.succeeded_ids))
  )
    return null;
  return data;
}

const explanations: Record<string, string> = {
  CANNOT_DEACTIVATE_DEFAULT_BRANCH: 'Chi nhánh mặc định phải tiếp tục hoạt động.',
  CANNOT_DEACTIVATE_DEFAULT_WAREHOUSE: 'Kho mặc định phải tiếp tục hoạt động.',
  SCOPE_FORBIDDEN: 'Nằm ngoài phạm vi được phân công.',
  FORBIDDEN: 'Bạn không có quyền cập nhật mục này.',
  ITEM_NOT_FOUND: 'Không tìm thấy mục này trong cửa hàng.',
  INTERNAL_ERROR: 'Máy chủ chưa cập nhật được mục này.',
};
export function failureDetail(code: string) {
  return Object.hasOwn(explanations, code)
    ? explanations[code] + ' (' + code + ')'
    : 'Chưa cập nhật được. Kiểm tra quyền và tải lại danh sách.';
}

/** FEAT-CAR-07 Slice B: the SCR-CAR-01 health read (A1 `GET /carrier-health`) and its labels. */

import { formatOccurredAt } from '@/features/branch-activity/format';
import {
  API_BASE,
  type CarrierAccountSummary,
  type Failure,
  type Result,
  headers,
  isObject,
  isUuid,
  oneOf,
  send,
} from './api';

export type HealthStatus = CarrierAccountSummary['health'];
const STATUSES: readonly HealthStatus[] = ['HEALTHY', 'DEGRADED', 'DOWN', 'STALE', 'UNKNOWN'];

/** The fields of a `CarrierHealth` row this screen shows; the rest stay in the API. */
export interface AccountHealthRow {
  carrier_account_id: string;
  status: HealthStatus;
  last_success_at: string | null;
}

/** D12: every chip carries its own text; the tone only repeats it. */
export const HEALTH_LABEL: Record<HealthStatus, string> = {
  HEALTHY: 'Hoạt động tốt',
  DEGRADED: 'Chậm hoặc lỗi một phần',
  DOWN: 'Gián đoạn',
  STALE: 'Lâu chưa gọi thành công',
  UNKNOWN: 'Chưa có dữ liệu',
};

export const HEALTH_TONE: Record<HealthStatus, 'ok' | 'warn' | 'risk' | 'info'> = {
  HEALTHY: 'ok',
  DEGRADED: 'warn',
  DOWN: 'risk',
  STALE: 'warn',
  UNKNOWN: 'info',
};

const RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const isTime = (v: unknown) =>
  typeof v === 'string' && RFC3339.test(v) && !Number.isNaN(Date.parse(v));

/** A row the column cannot fully explain makes the whole page unreadable, as for the list. */
const isHealth = (v: unknown) =>
  isObject(v) &&
  isUuid(v.carrier_account_id) &&
  oneOf(v.status, STATUSES) &&
  (v.last_success_at === null || isTime(v.last_success_at));

export const PAGE_SIZE = 200;
/** D13: 50 pages of 200 rows; an account beyond that keeps the list status. */
export const MAX_PAGES = 50;

/** Reads every page until a short one; the first failing page decides the outcome. */
export async function listHealth(
  token: string | null
): Promise<Result<Map<string, AccountHealthRow>>> {
  const rows = new Map<string, AccountHealthRow>();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const result = await send<AccountHealthRow[]>(
      `${API_BASE}/api/v1/carrier-health?page=${page}&page_size=${PAGE_SIZE}`,
      { headers: headers(token) },
      200,
      (data) => Array.isArray(data) && data.length <= PAGE_SIZE && data.every(isHealth)
    );
    if (!result.ok) return result;
    for (const r of result.data)
      rows.set(r.carrier_account_id, {
        carrier_account_id: r.carrier_account_id,
        status: r.status,
        last_success_at: r.last_success_at,
      });
    if (result.data.length < PAGE_SIZE) break;
  }
  return { ok: true, data: rows };
}

export type HealthState =
  | { phase: 'idle' }
  | { phase: 'loading' }
  | { phase: 'ready'; rows: Map<string, AccountHealthRow> }
  | { phase: 'failed'; failure: Failure };

/** D11: the health row decides status and last success together; the list status is the fallback. */
export function cellOf(account: CarrierAccountSummary, state: HealthState) {
  const row = state.phase === 'ready' ? state.rows.get(account.id) : undefined;
  const status = row?.status ?? account.health;
  let lastSuccess: string;
  if (state.phase === 'loading') lastSuccess = 'Đang tải thời điểm gọi thành công…';
  else if (state.phase === 'failed') lastSuccess = 'Chưa tải được thời điểm gọi thành công.';
  else if (!row) lastSuccess = 'Chưa có dữ liệu cuộc gọi.';
  else if (row.last_success_at)
    lastSuccess = `Gọi thành công gần nhất: ${formatOccurredAt(row.last_success_at)}`;
  else lastSuccess = 'Chưa có lần gọi thành công trong 7 ngày qua.';
  return { status, label: HEALTH_LABEL[status], tone: HEALTH_TONE[status], lastSuccess };
}

/** D13: what a failed health read means and how to recover; server text is never shown. */
export function healthFailureOf(failure: Failure) {
  if (failure.kind === 'expired')
    return {
      text: 'Phiên đăng nhập đã hết hạn nên chưa tải được sức khỏe kết nối.',
      action: 'sign-in' as const,
    };
  if (failure.kind === 'forbidden')
    return {
      text: 'Bạn không có quyền xem sức khỏe kết nối. Liên hệ chủ cửa hàng để được cấp quyền.',
      action: null,
    };
  return {
    text: 'Chưa tải được sức khỏe kết nối. Danh sách tài khoản không thay đổi; hãy thử lại.',
    action: 'retry' as const,
  };
}

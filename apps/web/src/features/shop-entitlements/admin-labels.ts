import type { ShopCapabilityId, ShopCapabilityState, ShopLimitValues } from '@shipde/contracts';
import { isLifecycleState, LIFECYCLE_LABEL } from '@/features/shop-lifecycle/lifecycle';

/** FEAT-ADM-06: labels and pure helpers of the admin capability and limits page. */
type LimitKey = keyof ShopLimitValues;

export function inactiveShopMessage(state: unknown) {
  const unavailable = 'Không thể xem hoặc thay đổi quyền và hạn mức của cửa hàng.';
  return isLifecycleState(state) && state !== 'ACTIVE'
    ? `Trạng thái cửa hàng: ${LIFECYCLE_LABEL[state]}. ${unavailable}`
    : unavailable;
}

/** FEAT-ADM-06 D4: catalog order and Vietnamese names. */
export const CAPABILITY_LABEL: Record<ShopCapabilityId, string> = {
  CARRIER_PERFORMANCE_READ: 'Báo cáo hiệu suất hãng',
  COD_BANK_RECONCILIATION: 'Đối soát ngân hàng COD',
  AUTO_ROUTING: 'Tự động chọn hãng',
  BULK_IMPORT: 'Nhập và tạo đơn hàng loạt',
  DATA_EXPORT: 'Xuất dữ liệu (trừ xuất COD của shop)',
  CLAIMS: 'Gửi khiếu nại',
};
export const CAPABILITIES = Object.keys(CAPABILITY_LABEL) as ShopCapabilityId[];

/** FEAT-ADM-06 D5. */
export const LIMIT_LABEL: Record<LimitKey, string> = {
  max_active_users: 'Người dùng (gồm lời mời đang chờ)',
  max_warehouses: 'Kho',
  max_branches: 'Chi nhánh',
  max_carrier_accounts: 'Tài khoản hãng',
};
export const LIMIT_KEYS = Object.keys(LIMIT_LABEL) as LimitKey[];

export const count = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;

export function isCapability(s: ShopCapabilityState | undefined, id: ShopCapabilityId) {
  return (
    !!s &&
    s.capability_id === id &&
    typeof s.enabled === 'boolean' &&
    typeof s.default_enabled === 'boolean' &&
    count(s.version) &&
    (s.source === 'default' || (s.source === 'explicit' && s.version > 0 && !!s.override))
  );
}

const when = (iso: string) =>
  new Date(iso).toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

export function sourceText(s: ShopCapabilityState) {
  const fallback = `Mặc định (${s.default_enabled ? 'mở' : 'khóa'})`;
  if (s.override?.lapsed && s.override.effective_until)
    return `Đặt riêng đã hết hạn ${when(s.override.effective_until)}, đang theo ${fallback.toLowerCase()}`;
  if (s.source === 'default') return fallback;
  return s.override?.effective_until
    ? `Đặt riêng đến ${when(s.override.effective_until)}`
    : 'Đặt riêng, không thời hạn';
}

/** "đang dùng 3 / hạn mức 5", with a warning when the limit sits below current use (D5). */
export function usageText(used: number, limit: number | null) {
  return `đang dùng ${used} / ${limit === null ? 'không giới hạn' : `hạn mức ${limit}`}`;
}

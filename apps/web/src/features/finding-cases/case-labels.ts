import type { FindingCase } from '@shipde/contracts';
import type { StatusTone } from '@/components/ui/StatusBadge';

export const CASE_STATE_LABEL: Record<FindingCase['status'], string> = {
  SUSPECTED: 'Nghi ngờ',
  NEEDS_DATA: 'Cần bổ sung dữ liệu',
  INTERNALLY_VERIFIED: 'Đã xác minh nội bộ',
  DISMISSED: 'Đã loại bỏ',
  READY_TO_SUBMIT: 'Sẵn sàng gửi',
  SUBMITTED: 'Đã gửi hãng',
  CARRIER_ACCEPTED_FULL: 'Hãng chấp nhận toàn bộ',
  CARRIER_ACCEPTED_PARTIAL: 'Hãng chấp nhận một phần',
  CARRIER_REJECTED: 'Hãng từ chối',
  SUPPLEMENTING: 'Đang bổ sung',
  ACCEPTED_UNPAID: 'Đã chấp nhận, chưa trả',
  PARTIALLY_RECOVERED: 'Đã thu hồi một phần',
  RECOVERED_FULL: 'Đã thu hồi toàn bộ',
  CLOSED_RECOVERED: 'Đóng, đã thu hồi',
  CLOSED_UNRECOVERED: 'Đóng, không thu hồi',
};

export const CASE_STATE_TONE: Record<FindingCase['status'], StatusTone> = {
  SUSPECTED: 'warn',
  NEEDS_DATA: 'warn',
  INTERNALLY_VERIFIED: 'info',
  DISMISSED: 'neutral',
  READY_TO_SUBMIT: 'brand',
  SUBMITTED: 'info',
  CARRIER_ACCEPTED_FULL: 'ok',
  CARRIER_ACCEPTED_PARTIAL: 'info',
  CARRIER_REJECTED: 'risk',
  SUPPLEMENTING: 'warn',
  ACCEPTED_UNPAID: 'warn',
  PARTIALLY_RECOVERED: 'info',
  RECOVERED_FULL: 'ok',
  CLOSED_RECOVERED: 'ok',
  CLOSED_UNRECOVERED: 'neutral',
};

export const FINDING_TYPE_LABEL: Record<FindingCase['finding']['type'], string> = {
  D1_WEIGHT: 'Lệch khối lượng',
  D2_FREIGHT: 'Lệch cước vận chuyển',
  D3_SURCHARGE: 'Phụ phí bất thường',
  D4_DUPLICATE: 'Tính phí trùng',
  D5_COD_MISMATCH: 'Lệch tiền COD',
  D6_OVERDUE_COD: 'COD quá hạn chưa trả',
  D7_MISSING: 'Thiếu trên bảng kê',
  R1_RETURN_GOODS: 'Hàng hoàn có vấn đề',
};

export const FINDING_STATUS_LABEL: Record<FindingCase['finding']['status'], string> = {
  OPEN: 'Đang mở',
  CONFIRMED: 'Đã xác nhận',
  DISPUTED: 'Đang tranh chấp',
  WAIVED: 'Đã bỏ qua',
  CARRIED_FORWARD: 'Chuyển kỳ sau',
  RESOLVED: 'Đã xử lý',
};

/**
 * Integer VND with `.` thousands grouping and `đ` (D14), from the integer itself: no float, no
 * locale data. null is a level that was never recorded, which is not 0.
 */
export function formatVnd(value: number | null): string {
  if (value === null) return 'Chưa ghi nhận';
  return `${String(value).replace(/\B(?=(\d{3})+(?!\d))/g, '.')} đ`;
}

/** Notice tones of the case panel and its sections. */
export type Tone = 'ok' | 'warn' | 'risk';
export const TONE: Record<Tone, string> = {
  ok: 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)',
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
};

import type {
  SettlementBatch,
  SettlementBatchWaybillTotals,
  SettlementPeriod,
} from '@shipde/contracts';
import type { StatusTone } from '@/components/ui/StatusBadge';
import type { ReadFailureKind } from './batch-api';

type Badge = { label: string; tone: StatusTone };

/** BR-BAT-01: the carrier's word and the bank's answer are two badges, never merged (D22). */
export const TRANSFER_BADGE: Record<SettlementBatch['carrier_transfer_status'], Badge> = {
  NOT_REPORTED: { label: 'Hãng chưa báo chuyển', tone: 'info' },
  REPORTED: { label: 'Hãng báo đã chuyển', tone: 'ok' },
};

export const BANK_BADGE: Record<SettlementBatch['bank_status'], Badge> = {
  NO_DATA: { label: 'Chưa có dữ liệu ngân hàng', tone: 'info' },
  UNMATCHED: { label: 'Ngân hàng chưa khớp', tone: 'risk' },
  MATCHED_FULL: { label: 'Ngân hàng nhận đủ', tone: 'ok' },
  RECEIVED_SHORT: { label: 'Ngân hàng nhận thiếu', tone: 'risk' },
  RECEIVED_OVER: { label: 'Ngân hàng nhận thừa', tone: 'warn' },
};

export const PERIOD_STATUS: Record<SettlementPeriod['status'], string> = {
  OPEN: 'Đang mở',
  CLOSED: 'Đã chốt',
};

/** D16: the batch's line nets against its control amount. */
export const CONTROL_BADGE: Record<SettlementBatchWaybillTotals['control_status'], Badge> = {
  MATCHED: { label: 'Tổng dòng khớp số tiền lô', tone: 'ok' },
  MISMATCH: { label: 'Tổng dòng lệch số tiền lô', tone: 'risk' },
  NO_LINES: { label: 'Lô chưa có vận đơn', tone: 'warn' },
};

/** D20: the stated waybill count against the member lines; NOT_STATED is never guessed as 0. */
export const COUNT_BADGE: Record<SettlementBatchWaybillTotals['waybill_count_status'], Badge> = {
  MATCHED: { label: 'Số vận đơn khớp số hãng khai', tone: 'ok' },
  MISMATCH: { label: 'Số vận đơn lệch số hãng khai', tone: 'risk' },
  NOT_STATED: { label: 'Hãng không khai số vận đơn', tone: 'info' },
};

/** Fixed text per failure kind; server messages are never shown (D24). */
export const FAILURE_TEXT: Record<Exclude<ReadFailureKind, 'session'>, string> = {
  forbidden: 'Vai trò của bạn chưa được cấp quyền chạy và xem đối soát.',
  'not-found':
    'Kỳ hoặc lô này không còn hoặc nằm ngoài tài khoản hãng bạn được giao. Hãy chọn lại kỳ.',
  invalid: 'Yêu cầu không hợp lệ. Hãy tải lại trang.',
  unavailable: 'Chưa tải được dữ liệu. Không có gì thay đổi; hãy thử lại.',
};

/** `2026-11-30` as 30/11/2026: a calendar date, shown without any time zone shift. */
export function formatDate(value: string): string {
  const [y, m, d] = value.split('-');
  return `${d}/${m}/${y}`;
}

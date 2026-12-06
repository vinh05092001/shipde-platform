import type { CodLedgerBankStatus, CodLedgerEntry, CodLedgerState } from '@shipde/contracts';

export const CARRIER_LABEL: Record<CodLedgerEntry['carrier_code'], string> = {
  GHN: 'GHN',
  GHTK: 'GHTK',
  VIETTEL_POST: 'Viettel Post',
  JT: 'J&T Express',
};

/**
 * State text and DESIGN.md badge. MATCHED only means the carrier's report agrees with the
 * expected amount; it never claims the cash was received (DEC-009, bank leg is FEAT-COD-01 A2).
 */
export const STATE_BADGE: Record<CodLedgerState, { label: string; className: string }> = {
  AWAITING_CARRIER_REPORT: { label: 'Chờ hãng báo', className: 'badge-info' },
  MATCHED: { label: 'Khớp báo cáo hãng', className: 'badge-ok' },
  SHORT: { label: 'Hãng báo thiếu', className: 'badge-risk' },
  OVER: { label: 'Hãng báo thừa', className: 'badge-warn' },
  MULTIPLE_STATEMENTS: { label: 'Nhiều bảng kê', className: 'badge-warn' },
};

/** What each state means for the finance user, shown in the line's detail. */
export const STATE_HINT: Record<CodLedgerState, string> = {
  AWAITING_CARRIER_REPORT: 'Chưa có dòng bảng kê nào khớp chính xác với vận đơn này.',
  MATCHED: 'Số hãng báo bằng COD dự kiến. Đây chưa phải xác nhận tiền đã về ngân hàng.',
  SHORT: 'Hãng báo thu ít hơn COD dự kiến. Cần kiểm tra trước khi chốt đối soát.',
  OVER: 'Hãng báo thu nhiều hơn COD dự kiến. Cần kiểm tra trước khi chốt đối soát.',
  MULTIPLE_STATEMENTS:
    'Vận đơn xuất hiện trên nhiều bảng kê. Số tiền từng bảng kê được giữ riêng, không cộng dồn.',
};

export const BANK_STATUS_BADGE: Record<CodLedgerBankStatus, { label: string; className: string }> =
  {
    RECEIVED: { label: 'Đã về ngân hàng', className: 'badge-ok' },
    PARTIALLY_RECEIVED: { label: 'Về một phần', className: 'badge-warn' },
    AWAITING_BANK: { label: 'Chờ tiền về NH', className: 'badge-info' },
    NO_TRANSFER_DUE: { label: 'Không phát sinh chuyển', className: 'badge-info' },
    MULTIPLE_BATCHES: { label: 'Nhiều lô đối soát', className: 'badge-warn' },
    NOT_IN_BATCH: { label: 'Chưa vào lô', className: 'badge-info' },
    RESTRICTED: { label: 'Giới hạn quyền TK hãng', className: 'badge-warn' },
  };

const TIMESTAMP = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'Asia/Ho_Chi_Minh',
});

/** RFC 3339 with any fraction length or lowercase `t`/`z`, shown in Vietnam time. */
export function formatTimestamp(value: string | null): string {
  if (value === null) return 'Chưa ghi nhận';
  const date = new Date(value.toUpperCase().replace(/(\.\d{1,3})\d*/, '$1'));
  return Number.isNaN(date.getTime()) ? value : TIMESTAMP.format(date);
}

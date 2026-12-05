import type { CarrierStatementValidation } from '@shipde/contracts';
import type { ValidationKind } from './validation-api';

type Report = CarrierStatementValidation;
type Reason = Report['blocking_reasons'][number];
type Group = Report['issues'][number];

/** D16: one fixed sentence per blocking reason. */
export const REASON_TEXT: Record<Reason, string> = {
  LINE_ERRORS: 'Có dòng lỗi chặn: thiếu hoặc sai giá trị bắt buộc.',
  BATCH_MISMATCH: 'Có lô có tổng cộng dòng khác tổng hãng khai.',
  BATCH_UNVERIFIABLE: 'Có lô không kiểm được tổng vì có dòng lỗi trong lô.',
  LINES_UNACCOUNTED:
    'Số dòng đã lưu không khớp số dòng ghi nhận lúc nhập: có dòng bị thiếu, không được dùng bảng kê này.',
};

export interface Headline {
  tone: 'ok' | 'warn' | 'risk';
  title: string;
  detail: string;
}

/** D16: whether the statement can go forward, in one line. Promotion itself is not on this card. */
export function headlineOf(report: Report): Headline {
  if (!report.promotable)
    return {
      tone: 'risk',
      title: 'Không dùng được: bảng kê bị chặn',
      detail: 'Xem các lý do dưới đây. Không dữ liệu nào trong bảng kê này được dùng.',
    };
  if (report.non_blocking.issue_count > 0)
    return {
      tone: 'warn',
      title: 'Sẵn sàng đưa vào đối soát, có cảnh báo',
      detail:
        'Cảnh báo không chặn bảng kê; chỉ những kiểm tra cần dữ liệu bị thiếu sẽ không chạy được cho các dòng đó. Bảng kê chưa được đưa vào đối soát.',
    };
  return {
    tone: 'ok',
    title: 'Sẵn sàng đưa vào đối soát',
    detail: 'Không có vấn đề chặn và mọi dòng đều có mặt. Bảng kê chưa được đưa vào đối soát.',
  };
}

/** D16: "2, 4, 7" and, when the group has more lines than rows shown, "và N dòng khác". */
export function rowsLine(group: Group): string {
  const shown = group.first_rows.join(', ');
  const more = group.line_count - group.first_rows.length;
  return more > 0 ? `${shown} và ${more} dòng khác` : shown;
}

export interface ValidationMessage {
  tone: 'warn' | 'risk';
  title: string;
  detail: string;
  /** The same GET may be sent again from the panel. */
  canReload: boolean;
}

/** D17: the message of every outcome but `loaded`. Server text is never used. */
export const VALIDATION_MESSAGES: Record<Exclude<ValidationKind, 'loaded'>, ValidationMessage> = {
  session: {
    tone: 'warn',
    title: 'Phiên đăng nhập đã hết hạn',
    detail: 'Đăng nhập lại để xem kết quả kiểm tra bảng kê.',
    canReload: false,
  },
  forbidden: {
    tone: 'risk',
    title: 'Không có quyền xem kết quả kiểm tra (403)',
    detail:
      'Vai trò của bạn cần quyền reconciliation:import_settlement_bank (Chủ shop, Kế toán, Tài chính).',
    canReload: false,
  },
  'not-found': {
    tone: 'risk',
    title: 'Không tìm thấy bảng kê (404)',
    detail: 'Bảng kê không tồn tại hoặc thuộc tài khoản hãng ngoài phạm vi của bạn.',
    canReload: false,
  },
  replaced: {
    tone: 'warn',
    title: 'Phiên đăng nhập đã được thay bằng một lần đăng nhập khác',
    detail: 'Tải lại trang để xem kết quả kiểm tra với phiên hiện tại.',
    canReload: false,
  },
  unknown: {
    tone: 'warn',
    title: 'Chưa tải được kết quả kiểm tra',
    detail:
      'Không có gì thay đổi. Thử tải lại; nếu lỗi lặp lại, gửi mã tra cứu cho bộ phận hỗ trợ.',
    canReload: true,
  },
};

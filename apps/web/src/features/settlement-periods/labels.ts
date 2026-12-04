import type { FailureKind, ReopenReason } from './period-api';

export const STATUS_LABEL = { OPEN: 'Đang mở', CLOSED: 'Đã đóng' } as const;

export const REASON_LABEL: Record<ReopenReason, string> = {
  LATE_CARRIER_DATA: 'Hãng gửi dữ liệu muộn',
  BANK_CORRECTION: 'Ngân hàng điều chỉnh',
  AUDIT_CORRECTION: 'Sửa sai sót đối soát',
  OTHER: 'Lý do khác',
};

/** D16: fixed text per failure; the reopen refusal names the finance approver grant. */
export function failureText(kind: FailureKind, reopen: boolean): string {
  switch (kind) {
    case 'forbidden':
      return reopen
        ? 'Chỉ người duyệt tài chính (Chủ shop hoặc Tài chính) được mở lại kỳ. Kỳ chưa thay đổi.'
        : 'Bạn không có quyền đóng kỳ đối soát. Kỳ chưa thay đổi.';
    case 'not-found':
      return 'Không tìm thấy kỳ này nữa. Danh sách đã được tải lại.';
    case 'already-closed':
      return 'Kỳ này đã được đóng trước đó. Danh sách đã được tải lại.';
    case 'already-open':
      return 'Kỳ này đang mở, không cần mở lại. Danh sách đã được tải lại.';
    case 'invalid':
      return 'Yêu cầu không hợp lệ. Kiểm tra lý do và ghi chú rồi gửi lại.';
    case 'session':
      return 'Phiên đăng nhập đã hết hạn.';
    default:
      return 'Chưa rõ kết quả: không kết nối được hoặc câu trả lời không hợp lệ. Bấm “Thử lại” để gửi lại đúng lệnh này; lệnh chỉ được thực hiện một lần.';
  }
}

export const formatDate = (day: string) => day.split('-').reverse().join('/');
export const formatTime = (iso: string) =>
  new Date(iso).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });

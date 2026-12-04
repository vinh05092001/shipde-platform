import type { MatchFailure, MatchStatus } from './api';

/** One Vietnamese label and hint per stored result status (D17). */
export const STATUS_TEXT: Record<MatchStatus, { label: string; hint: string }> = {
  MATCHED: { label: 'Khớp đúng 1 vận đơn', hint: 'Cùng tài khoản hãng và cùng mã vận đơn.' },
  NO_MATCH: { label: 'Không tìm thấy vận đơn', hint: 'Không vận đơn nào của tài khoản có mã này.' },
  AMBIGUOUS: {
    label: 'Nhiều vận đơn trùng mã',
    hint: 'Hai vận đơn trở lên cùng mã; hệ thống không tự chọn.',
  },
};

/** Fixed text per failure (D18); the server message is never shown. */
export const FAILURE_TEXT: Record<MatchFailure, string> = {
  expired:
    'Phiên đăng nhập của tab này không còn hiệu lực; một tab khác đã đăng nhập lại. Tải lại trang để dùng phiên hiện tại.',
  forbidden:
    'Vai trò của bạn chưa được cấp quyền chạy đối soát, hoặc bảng kê có vận đơn thuộc kho hay chi nhánh ngoài phạm vi của bạn. Không có kết quả nào được lưu.',
  not_found: 'Không tìm thấy bảng kê này, hoặc bảng kê thuộc tài khoản hãng ngoài phạm vi của bạn.',
  not_staged:
    'Bảng kê đang bị chặn vì còn lỗi dữ liệu nên chưa thể khớp vận đơn. Hãy sửa tệp và nhập lại bảng kê.',
  busy: 'Bảng kê đang được khớp ở một phiên khác. Chờ giây lát rồi thử lại để xem kết quả.',
  unknown:
    'Chưa nhận được kết quả. Việc khớp có thể đã chạy; bấm Thử lại để xem kết quả đã lưu, bảng kê không bị khớp hai lần.',
};

/** Failures after which a resend can still help (D15). */
export const RETRYABLE: readonly MatchFailure[] = ['busy', 'unknown'];

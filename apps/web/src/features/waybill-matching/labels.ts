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

/** Fixed text per failure of the per-line read (D23); the server message is never shown. */
export const LINE_FAILURE_TEXT: Record<MatchFailure, string> = {
  expired: FAILURE_TEXT.expired,
  forbidden: 'Vai trò của bạn chưa được cấp quyền xem kết quả khớp vận đơn của bảng kê này.',
  not_found: FAILURE_TEXT.not_found,
  not_staged: 'Bảng kê đang bị chặn vì còn lỗi dữ liệu nên không có kết quả khớp từng dòng.',
  busy: 'Chưa tải được kết quả từng dòng. Bấm Thử lại; các dòng đã hiện vẫn giữ nguyên.',
  unknown: 'Chưa tải được kết quả từng dòng. Bấm Thử lại; các dòng đã hiện vẫn giữ nguyên.',
};

/** Failures after which reading the same page again can help (D22). */
export const LINE_RETRYABLE: readonly MatchFailure[] = ['busy', 'unknown'];

/** Which rule decided a line (FEAT-MAT-01 primary, FEAT-MAT-02 secondary). */
export const RULE_TEXT: Record<string, string> = {
  PRIMARY_EXACT: 'Mã vận đơn',
  SECONDARY_EXACT: 'Mã đơn nguồn',
};

/** Why a line was not matched (D9). */
export const REASON_TEXT: Record<string, string> = {
  NO_CANDIDATE: 'Không có vận đơn nào khớp theo quy tắc này',
  NO_SOURCE_ORDER_ID: 'Không có vận đơn cùng mã và dòng không có mã đơn nguồn',
  AMBIGUOUS_CANDIDATES: 'Nhiều vận đơn cùng khớp; hệ thống không tự chọn',
};

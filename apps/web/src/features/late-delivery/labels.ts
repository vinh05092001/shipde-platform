import type { MatchFailure } from '../waybill-matching/api';
import type { LateOutcome } from './api';

/** One Vietnamese label and hint per stored outcome (D14). */
export const OUTCOME_TEXT: Record<LateOutcome, { label: string; hint: string }> = {
  LATE_SUSPECTED: {
    label: 'Nghi giao trễ',
    hint: 'Thời gian vận chuyển theo hành trình dài hơn mốc tham chiếu.',
  },
  ON_TIME: { label: 'Không trễ', hint: 'Bằng hoặc ngắn hơn mốc tham chiếu.' },
  NOT_DELIVERED: {
    label: 'Chưa giao thành công',
    hint: 'Đơn chưa ở trạng thái đã giao, nên không xét trễ.',
  },
  NO_SHIPMENT: {
    label: 'Không tìm thấy vận đơn',
    hint: 'Không vận đơn nào của tài khoản hãng này có mã này.',
  },
  UNVERIFIABLE: {
    label: 'Không kiểm tra được',
    hint: 'Thiếu mốc lấy hàng hoặc giao hàng, hoặc các mốc mâu thuẫn.',
  },
};

/** Fixed text per failure (D15); the server message is never shown. */
export const FAILURE_TEXT: Record<MatchFailure, string> = {
  expired:
    'Phiên đăng nhập của tab này không còn hiệu lực; một tab khác đã đăng nhập lại. Tải lại trang để dùng phiên hiện tại.',
  forbidden:
    'Vai trò của bạn chưa được cấp quyền chạy đối soát, hoặc bảng kê có vận đơn thuộc kho hay chi nhánh ngoài phạm vi của bạn. Không có kết quả nào được lưu.',
  not_found: 'Không tìm thấy bảng kê này, hoặc bảng kê thuộc tài khoản hãng ngoài phạm vi của bạn.',
  not_staged:
    'Bảng kê đang bị chặn vì còn lỗi dữ liệu nên chưa thể kiểm tra giao trễ. Hãy sửa tệp và nhập lại bảng kê.',
  busy: 'Bảng kê đang được kiểm tra với cùng mốc ở một phiên khác. Chờ giây lát rồi thử lại để xem kết quả.',
  unknown:
    'Chưa nhận được kết quả. Việc kiểm tra có thể đã chạy; bấm Thử lại để xem kết quả đã lưu, mỗi mốc chỉ được kiểm tra một lần.',
};

/** Failures after which resending the same reference can still help (D15, A1 D7). */
export const RETRYABLE: readonly MatchFailure[] = ['busy', 'unknown'];

export const REFERENCE_ERROR = 'Nhập số giờ nguyên từ 1 đến 720, không có số 0 ở đầu.';

export const SUSPICION_NOTICE =
  'Đây chỉ là nghi vấn: chưa có chính sách giao hàng được duyệt và chưa xác minh nguyên nhân chậm. Không có số tiền nào được tính và chưa có gì được đòi từ hãng.';

/** Whole minutes as "X giờ Y phút" (D14). */
export function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} phút`;
  return rest === 0 ? `${hours} giờ` : `${hours} giờ ${rest} phút`;
}

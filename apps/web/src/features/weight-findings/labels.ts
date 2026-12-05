import type { WeightCheckFailure, WeightOutcome } from './api';

/** One Vietnamese label and hint per stored outcome (D14). */
export const OUTCOME_TEXT: Record<WeightOutcome, { label: string; hint: string }> = {
  WEIGHT_SUSPECTED: {
    label: 'Nghi vấn cân nặng',
    hint: 'Hãng tính cân nặng lớn hơn cân nặng shop khai.',
  },
  WITHIN_DECLARED: {
    label: 'Không vượt cân khai',
    hint: 'Cân nặng hãng tính bằng hoặc nhỏ hơn cân nặng shop khai.',
  },
  NO_SHIPMENT: {
    label: 'Không tìm thấy vận đơn',
    hint: 'Không vận đơn nào của tài khoản hãng này có mã này; dòng chưa được kiểm tra.',
  },
  UNVERIFIABLE: {
    label: 'Chưa kiểm tra được',
    hint: 'Thiếu cân nặng hãng tính hoặc vận đơn chưa có cân nặng khai.',
  },
};

/** Fixed text per failure (D12); the server message is never shown. */
export const FAILURE_TEXT: Record<WeightCheckFailure, string> = {
  expired:
    'Phiên đăng nhập của tab này không còn hiệu lực; một tab khác đã đăng nhập lại. Tải lại trang để dùng phiên hiện tại.',
  forbidden:
    'Vai trò của bạn chưa được cấp quyền chạy kiểm tra đối soát, hoặc bảng kê có vận đơn thuộc kho hay chi nhánh ngoài phạm vi của bạn. Không có kết quả nào được lưu.',
  not_found: 'Không tìm thấy bảng kê này, hoặc bảng kê thuộc tài khoản hãng ngoài phạm vi của bạn.',
  not_staged:
    'Bảng kê đang bị chặn vì còn lỗi dữ liệu nên chưa thể kiểm tra cân nặng. Hãy sửa tệp và nhập lại bảng kê.',
  busy: 'Bảng kê đang được kiểm tra ở một phiên khác. Chờ giây lát rồi thử lại để xem kết quả.',
  unknown:
    'Chưa nhận được kết quả. Việc kiểm tra có thể đã chạy; bấm Thử lại để xem kết quả đã lưu, bảng kê không bị kiểm tra hai lần.',
};

/** Failures after which a resend can still help (D7, D12). */
export const RETRYABLE: readonly WeightCheckFailure[] = ['busy', 'unknown'];

const GRAMS = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 0 });

/** Whole grams with Vietnamese digit grouping and the unit (D14). */
export const formatGrams = (grams: number): string => `${GRAMS.format(grams)} g`;

import type { ListFailure, MissingReason, MissingState } from './api';

/** One Vietnamese label and hint per missing-statement state (D15, BR-MIS-01). */
export const STATE_TEXT: Record<MissingState, { label: string; hint: string }> = {
  OVERDUE_MISSING_COD_SUSPECTED: {
    label: 'Quá hạn, nghi thiếu COD',
    hint: 'Đã qua ngày chuyển tiền dự kiến mà hãng chưa báo vận đơn.',
  },
  BATCH_CLOSED_WAITING_TRANSFER: {
    label: 'Đã chốt kỳ, chờ chuyển tiền',
    hint: 'Kỳ đối soát đã chốt; chưa tới hết ngày chuyển tiền dự kiến.',
  },
  ELIGIBLE_WAITING_BATCH: {
    label: 'Đủ điều kiện, chờ chốt kỳ',
    hint: 'Đã đủ ngày đối soát; chờ lần chốt kỳ tiếp theo.',
  },
  NOT_ELIGIBLE: {
    label: 'Chưa đủ điều kiện đối soát',
    hint: 'Chưa đủ số ngày sau giao hàng theo chính sách.',
  },
  VALID_EXCLUSION: {
    label: 'Loại trừ hợp lệ',
    hint: 'Ngưỡng tài khoản chưa được áp dụng, nên hiện chưa có vận đơn nào ở trạng thái này.',
  },
  DATA_INCOMPLETE: {
    label: 'Thiếu dữ liệu để xác định',
    hint: 'Không tính được mốc thời gian; không bao giờ bị coi là quá hạn.',
  },
};

/** Why a waybill is DATA_INCOMPLETE (A1 D7, A2 D12). */
export const REASON_TEXT: Record<MissingReason, string> = {
  NO_DELIVERY_TIME: 'Chưa có thời điểm giao hàng',
  NO_SETTLEMENT_POLICY: 'Tài khoản hãng chưa có chính sách đối soát được duyệt',
  INVALID_SETTLEMENT_POLICY: 'Chính sách đối soát không hợp lệ hoặc có hai phiên bản cùng hiệu lực',
  NO_BATCH_CLOSE: 'Chính sách không có ngày chốt kỳ nào',
  NO_LOCKED_REMITTANCE: 'Chưa có kết quả chốt chuyển tiền cho vận đơn',
};

/** Fixed text per failure (D17); the server message is never shown. */
export const FAILURE_TEXT: Record<ListFailure, string> = {
  expired:
    'Phiên đăng nhập của tab này không còn hiệu lực; một tab khác đã đăng nhập lại. Tải lại trang để dùng phiên hiện tại.',
  forbidden:
    'Vai trò của bạn chưa được cấp quyền chạy hoặc xem kiểm toán đối soát, hoặc phiên này không thuộc cửa hàng nào.',
  unavailable: 'Vận đơn không còn khả dụng. Tải lại danh sách.',
  busy: 'Máy chủ đang bận và chưa đọc được danh sách. Thử lại sau giây lát.',
  unknown: 'Chưa tải được danh sách vận đơn chưa có trên bảng kê. Thử lại.',
};

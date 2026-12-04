import type { ProcessingStatus, StatusFailure } from './api';

/** One Vietnamese label and meaning per processing status (D12, A2 D8). */
export const STATUS_TEXT: Record<ProcessingStatus, { label: string; hint: string }> = {
  MATCHED: {
    label: 'Đã khớp',
    hint: 'Hãng tính phí và Ship Dễ có đúng một vận đơn cho mã này.',
  },
  CARRIER_ONLY: {
    label: 'Chỉ có ở hãng',
    hint: 'Hãng tính phí nhưng chưa tìm thấy vận đơn nào của Ship Dễ.',
  },
  AMBIGUOUS: {
    label: 'Chưa rõ vận đơn',
    hint: 'Mã này có thể là nhiều vận đơn; cần ghép tay, hệ thống không tự chọn.',
  },
  DATA_INCOMPLETE: {
    label: 'Thiếu dữ liệu',
    hint: 'Bảng kê đang bị chặn vì lỗi dữ liệu; cần nhập lại bảng kê đã sửa.',
  },
};

/** Fixed text per failure (D15); the server message is never shown. */
export const FAILURE_TEXT: Record<StatusFailure, string> = {
  expired:
    'Phiên đăng nhập của tab này không còn hiệu lực; một tab khác đã đăng nhập lại. Tải lại trang để dùng phiên hiện tại.',
  forbidden:
    'Vai trò của bạn chưa được cấp quyền xem kết quả đối soát của bảng kê này. Không có gì được thay đổi.',
  not_found: 'Không tìm thấy bảng kê này, hoặc bảng kê thuộc tài khoản hãng ngoài phạm vi của bạn.',
  not_matched:
    'Bảng kê này chưa được ghép vận đơn nên chưa có trạng thái xử lý. Hãy chạy ghép vận đơn trước, rồi quay lại trang này.',
  unknown: 'Chưa tải được trạng thái xử lý của bảng kê. Bấm Thử lại; việc xem không thay đổi gì.',
};

export const BLOCKED_NOTICE =
  'Bảng kê đang bị chặn vì còn lỗi dữ liệu, nên mọi vận đơn trong đó đều là Thiếu dữ liệu cho đến khi nhập bảng kê đã sửa.';

export const SOURCE_ONLY_NOTICE =
  'Danh sách chỉ gồm các mã có trên bảng kê này; vận đơn Ship Dễ chưa được hãng tính phí sẽ được liệt kê theo kỳ đối soát.';

export const SCOPE_HIDDEN = 'Vận đơn ngoài phạm vi chi nhánh/kho của bạn';

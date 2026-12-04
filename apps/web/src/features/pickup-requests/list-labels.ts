import type { ListFailure, PickupStatus } from './pickup-list-api';

export const STATUS_LABEL: Record<PickupStatus, string> = {
  REQUESTED: 'Đã yêu cầu',
  HANDED_OVER: 'Đã bàn giao',
  CANCELLED: 'Đã hủy',
};

export const STATUS_TONE: Record<PickupStatus, 'ok' | 'warn' | 'risk'> = {
  REQUESTED: 'warn',
  HANDED_OVER: 'ok',
  CANCELLED: 'risk',
};

/** D13/D14: a fixed title and next step per failure; the server's own text is never shown. */
export const LIST_FAILURE_TEXT: Record<ListFailure, [string, string]> = {
  expired: ['Phiên đăng nhập đã hết hạn', 'Hãy đăng nhập lại. Không có gì bị hủy.'],
  forbidden: [
    'Bạn không có quyền với yêu cầu lấy hàng (403)',
    'Cần quyền in/bàn giao vận đơn (shipment:print_handover) trên kho và tài khoản hãng của yêu cầu. Liên hệ chủ cửa hàng để được cấp quyền.',
  ],
  not_found: [
    'Không tìm thấy yêu cầu lấy hàng',
    'Yêu cầu không tồn tại, không thuộc cửa hàng hiện tại hoặc nằm ngoài kho, tài khoản hãng bạn được xem. Tải lại danh sách.',
  ],
  invalid: ['Bộ lọc không hợp lệ', 'Chọn lại ngày lấy hàng rồi thử lại.'],
  cancel_not_allowed: [
    'Không thể hủy: tài xế đã nhận hàng',
    'Yêu cầu này đã được bàn giao nên không hủy được. Tải lại danh sách để xem trạng thái mới.',
  ],
  unavailable: [
    'Chưa nhận được kết quả',
    'Không chắc Ship Dễ đã xử lý. Bấm Thử lại hoặc Tải thêm; hủy lại một yêu cầu đã hủy không thay đổi gì.',
  ],
};

import type { PickupHandover, PickupRequest } from '@shipde/contracts';
import type { HandoverFailure } from './handover-api';

export const SHIFT_LABEL: Record<PickupRequest['shift'], string> = {
  MORNING: 'Ca sáng (08:00–12:00)',
  AFTERNOON: 'Ca chiều (13:00–17:00)',
  EVENING: 'Ca tối (18:00–21:00)',
};

export const CARRIER_LABEL: Record<PickupRequest['carrier_code'], string> = {
  GHN: 'GHN',
  GHTK: 'GHTK',
  VIETTEL_POST: 'Viettel Post',
  JT: 'J&T Express',
};

export const OUTCOME_LABEL: Record<PickupHandover['items'][number]['outcome'], string> = {
  HANDED_OVER: 'Đã giao cho tài xế',
  MISSING: 'Không giao (đã rời yêu cầu lấy hàng)',
};

export const STATUS_TEXT: Record<PickupHandover['status'], [string, string]> = {
  COMPLETE: ['Đã bàn giao đủ', 'Tài xế đã nhận mọi kiện của yêu cầu lấy hàng.'],
  PARTIAL: [
    'Bàn giao thiếu',
    'Các kiện không giao đã rời yêu cầu này và có thể đặt vào một yêu cầu lấy hàng khác.',
  ],
};

/** D9/D10: a fixed title and next step per failure; the server's own text is never shown. */
export const FAILURE_TEXT: Record<HandoverFailure, [string, string]> = {
  expired: ['Phiên đăng nhập đã hết hạn', 'Hãy đăng nhập lại. Không có gì được ghi nhận.'],
  forbidden: [
    'Bạn không có quyền bàn giao yêu cầu lấy hàng này (403)',
    'Cần quyền in/bàn giao vận đơn (shipment:print_handover) trên kho và tài khoản hãng của yêu cầu. Liên hệ chủ cửa hàng để được cấp quyền.',
  ],
  not_found: [
    'Không tìm thấy yêu cầu lấy hàng',
    'Yêu cầu không tồn tại, không thuộc cửa hàng hiện tại hoặc nằm ngoài kho, tài khoản hãng bạn được xem.',
  ],
  invalid: [
    'Yêu cầu bàn giao không hợp lệ',
    'Không có gì được ghi nhận. Tải lại trang rồi thử lại.',
  ],
  idempotency_conflict: [
    'Mã yêu cầu bàn giao đã dùng cho danh sách khác',
    'Không có gì được ghi nhận. Kiểm tra lại các kiện đã chọn rồi xác nhận lại.',
  ],
  handover_already_recorded: [
    'Yêu cầu này đã được bàn giao',
    'Một lần bàn giao khác đã được ghi nhận trước. Bấm Tải lại để xem kết quả đã lưu.',
  ],
  pickup_not_due: [
    'Chưa tới ngày lấy hàng',
    'Chỉ ghi nhận bàn giao từ 00:00 ngày lấy hàng (giờ Việt Nam). Không có gì được ghi nhận.',
  ],
  handover_not_allowed: [
    'Có kiện không còn thuộc yêu cầu này',
    'Danh sách kiện đã thay đổi. Không có gì được ghi nhận. Tải lại trang để xem danh sách mới.',
  ],
  pickup_not_open: [
    'Yêu cầu lấy hàng đã bị hủy',
    'Không có gì được ghi nhận. Các kiện đã rời yêu cầu này; hãy tạo yêu cầu lấy hàng mới.',
  ],
  unavailable: [
    'Chưa nhận được kết quả',
    'Không chắc yêu cầu đã tới Ship Dễ. Bấm Kiểm tra lại: yêu cầu dùng lại cùng mã nên không ghi nhận hai lần.',
  ],
};

export const TONE_CLASS = {
  ok: 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)',
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
} as const;

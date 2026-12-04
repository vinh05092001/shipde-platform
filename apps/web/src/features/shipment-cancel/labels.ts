import type { CancelFailure, CancelReason, CancelRequest } from './cancel-api';

export const REASON_LABEL: Record<CancelReason, string> = {
  CUSTOMER_REQUEST: 'Khách hàng yêu cầu hủy',
  WRONG_INFORMATION: 'Thông tin đơn bị sai',
  OUT_OF_STOCK: 'Hết hàng',
  DUPLICATE: 'Tạo trùng vận đơn',
  OTHER: 'Lý do khác',
};

type Tone = 'ok' | 'warn' | 'risk';

/** D14: each recorded status with what it means for the shipment and what to do next. */
export const OUTCOME: Record<
  CancelRequest['status'],
  { tone: Tone; title: string; detail: string }
> = {
  CANCELLED: {
    tone: 'ok',
    title: 'Đã hủy vận đơn',
    detail: 'Hãng vận chuyển đã xác nhận hủy. Vận đơn chuyển sang trạng thái Đã hủy.',
  },
  MANUAL_REQUIRED: {
    tone: 'warn',
    title: 'Cần hủy thủ công trên cổng hãng',
    detail:
      'Ship Dễ chưa thể gửi lệnh hủy tới hãng này. Vận đơn chưa bị hủy: hãy hủy trên cổng của hãng vận chuyển.',
  },
  OUTCOME_UNKNOWN: {
    tone: 'risk',
    title: 'Chưa rõ hãng đã hủy hay chưa',
    detail:
      'Hãng chưa trả lời kết quả. Vận đơn chưa bị hủy. Bấm Kiểm tra lại để hỏi trạng thái từ hãng; Ship Dễ không gửi lệnh hủy lần nữa.',
  },
  PENDING: {
    tone: 'warn',
    title: 'Đang chờ hãng trả lời',
    detail: 'Lệnh hủy đang được hãng xử lý. Vận đơn chưa bị hủy. Kiểm tra lại sau ít phút.',
  },
  REJECTED: {
    tone: 'risk',
    title: 'Hãng từ chối hủy',
    detail: 'Hãng vận chuyển không chấp nhận lệnh hủy. Vận đơn giữ nguyên trạng thái.',
  },
};

export const FAILURE_REASON: Record<NonNullable<CancelRequest['failure_code']>, string> = {
  CARRIER_REJECTED: 'Hãng từ chối lệnh hủy.',
  CARRIER_UNSUPPORTED: 'Hãng hoặc tài khoản chưa hỗ trợ hủy qua Ship Dễ.',
  CARRIER_PARTNER_CONFIRMATION_REQUIRED: 'Cần hãng xác nhận quyền hủy cho tài khoản đối tác.',
  CARRIER_UNAVAILABLE: 'Không kết nối được hãng vận chuyển.',
};

export const FAILURE_TEXT: Record<CancelFailure, [string, string]> = {
  expired: ['Phiên đăng nhập đã hết hạn', 'Hãy đăng nhập lại. Vận đơn không thay đổi.'],
  forbidden: [
    'Bạn không có quyền hủy vận đơn này (403)',
    'Cần quyền hủy/giao lại vận đơn (shipment:cancel_redeliver) trên chi nhánh và kho của vận đơn. Liên hệ chủ cửa hàng để được cấp quyền.',
  ],
  not_found: [
    'Không tìm thấy vận đơn',
    'Vận đơn không tồn tại, không thuộc cửa hàng hiện tại hoặc nằm ngoài chi nhánh, kho bạn được xem.',
  ],
  invalid: ['Yêu cầu hủy không hợp lệ', 'Không có gì được ghi nhận. Tải lại trang rồi thử lại.'],
  shipment_already_cancelled: ['Vận đơn đã được hủy trước đó', 'Không cần hủy lần nữa.'],
  shipment_not_cancellable: [
    'Vận đơn không còn hủy được',
    'Hãng đã lấy hàng hoặc vận đơn đã qua bước lấy hàng. Chỉ hủy được trước khi lấy hàng.',
  ],
  cancel_in_progress: [
    'Đang có một yêu cầu hủy chưa xong',
    'Vận đơn đã có yêu cầu hủy đang chờ hãng. Kiểm tra lại sau ít phút.',
  ],
  idempotency_conflict: [
    'Yêu cầu hủy bị trùng mã',
    'Mã yêu cầu này đã dùng cho một lý do khác. Không có gì được ghi nhận; hãy xác nhận lại.',
  ],
  carrier_action_not_permitted: [
    'Tài khoản hãng chưa được phép thao tác',
    'Tài khoản hãng của vận đơn chỉ được quyền xem. Chủ cửa hàng cần cấp quyền thao tác cho tài khoản này.',
  ],
  unavailable: [
    'Chưa nhận được kết quả hủy',
    'Không chắc yêu cầu đã tới Ship Dễ. Bấm Kiểm tra lại: yêu cầu dùng lại cùng mã nên không gửi hủy hai lần.',
  ],
};

export const TONE_CLASS: Record<Tone, string> = {
  ok: 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)',
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
};

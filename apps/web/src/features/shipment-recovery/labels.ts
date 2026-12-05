import type { ShipmentRecoveryAccount, ShipmentRecoveryIssue } from '@shipde/contracts';
import type { PlanAction, RecoveryFailure } from './api';

type Outcome = ShipmentRecoveryAccount['outcome'];
type Reason = NonNullable<ShipmentRecoveryAccount['reason']>;

export const CARRIER_LABEL: Record<ShipmentRecoveryAccount['carrier_code'], string> = {
  GHN: 'GHN',
  GHTK: 'GHTK',
  VIETTEL_POST: 'Viettel Post',
  JT: 'J&T Express',
};

export const FIELD_LABEL: Record<ShipmentRecoveryIssue['field'], string> = {
  sender_warehouse: 'Kho gửi hàng',
  recipient_province: 'Tỉnh/thành phố người nhận',
  recipient_district: 'Quận/huyện người nhận',
  recipient_ward: 'Phường/xã người nhận',
};

/** The reason groups of SCR-QUOTE-01 (FEAT-AVL-02 UI states). An outage is never "unsupported". */
export const OUTCOME_LABEL: Record<Outcome, { label: string; badge: string }> = {
  CHECKABLE: { label: 'Kiểm tra được tuyến', badge: 'badge-ok' },
  UNKNOWN_ERROR: { label: 'Hãng đang gián đoạn', badge: 'badge-warn' },
  ACCOUNT_ACTION_REQUIRED: { label: 'Cần kết nối lại tài khoản', badge: 'badge-risk' },
  MANUAL_ONLY: { label: 'Chỉ tạo được trên cổng hãng', badge: 'badge-info' },
  // FEAT-AVL-02 A2: the carrier's own answer for every service of the account.
  UNSUPPORTED: { label: 'Hãng không nhận tuyến hoặc kiện này', badge: 'badge-risk' },
  INPUT_REQUIRED: { label: 'Thiếu thông tin', badge: 'badge-warn' },
};

export const REASON_LABEL: Record<Reason, string> = {
  TEMPORARILY_UNAVAILABLE:
    'Hãng tạm thời không phản hồi. Đây là sự cố tạm thời, chưa có kết luận gì về tuyến giao này.',
  ACCOUNT_NOT_VERIFIED: 'Tài khoản chưa được xác minh kết nối.',
  ACCOUNT_INACTIVE: 'Tài khoản đã ngừng hoạt động hoặc đã bị thu hồi.',
  PARTNER_CONFIRMATION_REQUIRED: 'Hãng cần xác nhận hợp tác trước khi dùng API.',
  UNVERIFIED: 'API kiểm tra tuyến hoặc tạo đơn của hãng chưa được xác minh chính thức.',
  OBSERVE_ONLY: 'Tài khoản chỉ có quyền theo dõi, không tạo đơn qua API.',
  ADDRESS_LEVEL_REQUIRED:
    'Hãng cần địa chỉ chi tiết hơn (quận/huyện hoặc phường/xã đã xác nhận) ở điểm gửi hoặc điểm nhận.',
  ROUTE_NOT_SERVED: 'Hãng không phục vụ tỉnh/thành phố gửi hoặc nhận của đơn này.',
  WEIGHT_LIMIT_EXCEEDED: 'Kiện hàng nặng hơn mức hãng nhận.',
  SIZE_LIMIT_EXCEEDED: 'Kích thước kiện hàng vượt mức hãng nhận.',
  COD_LIMIT_EXCEEDED: 'Tiền thu hộ (COD) vượt mức hãng nhận.',
  GOODS_PROHIBITED: 'Hãng không nhận loại hàng này.',
  GOODS_NOT_ALLOWED_FOR_SERVICE: 'Loại hàng này không đi được bằng dịch vụ của hãng.',
  CARRIER_REJECTED: 'Hãng đã trả lời không nhận tuyến hoặc kiện hàng này.',
};

export const ACCOUNT_ACTION_LABEL: Record<ShipmentRecoveryAccount['actions'][number], string> = {
  EDIT_INPUT: 'sửa thông tin đơn',
  RETRY: 'kiểm tra lại sau',
  FIX_CONNECTION: 'sửa kết nối',
  MANUAL_CARRIER: 'gửi thủ công qua cổng hãng',
};

export const ACTION_LABEL: Record<PlanAction, string> = {
  EDIT_INPUT: 'Sửa thông tin còn thiếu',
  CONNECT_CARRIER: 'Kết nối hãng vận chuyển',
  RETRY: 'Kiểm tra lại',
  FIX_CONNECTION: 'Sửa kết nối tài khoản',
  CHECK_OPTIONS: 'Xem lựa chọn vận chuyển',
  KEEP_DRAFT: 'Giữ bản nháp',
  MANUAL_CARRIER: 'Gửi qua cổng hãng (thủ công)',
};

export const FAILURE_LABEL: Record<RecoveryFailure, string> = {
  expired: 'Phiên đăng nhập đã hết hạn. Đăng nhập lại để xem cách xử lý bản nháp này.',
  forbidden:
    'Bạn không có quyền xem lựa chọn vận chuyển của bản nháp này (shipment:create_update). Liên hệ chủ shop để được cấp quyền.',
  not_found: 'Không tìm thấy bản nháp vận đơn này trong phạm vi của bạn.',
  unavailable:
    'Chưa tải được cách xử lý cho bản nháp này. Bản nháp không thay đổi; kiểm tra kết nối rồi thử lại.',
};

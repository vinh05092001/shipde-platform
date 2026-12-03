import type { CarrierFallbackItem } from '@shipde/contracts';

type Capability = CarrierFallbackItem['capability'];
type Reason = NonNullable<CarrierFallbackItem['reason']>;
export type Tone = 'ok' | 'warn' | 'risk';

/** Vietnamese names of the FEAT-CAR-09 capability vocabulary (the carrier capability matrix). */
export const CAPABILITY_LABEL: Record<Capability, string> = {
  ADDRESS_MAPPING: 'Ánh xạ địa chỉ',
  SERVICEABILITY: 'Kiểm tra tuyến phục vụ',
  LIVE_QUOTE: 'Báo giá',
  EDD_SLA: 'Ngày giao dự kiến',
  CREATE_SHIPMENT: 'Tạo vận đơn',
  LOOKUP_BY_REFERENCE: 'Tra cứu theo mã đơn của shop',
  UPDATE_SHIPMENT: 'Cập nhật vận đơn',
  CANCEL_BEFORE_PICKUP: 'Hủy vận đơn trước khi lấy hàng',
  LABEL: 'In nhãn',
  PICKUP: 'Hẹn lấy hàng',
  TRACKING_POLLING: 'Tra cứu hành trình',
  STATUS_WEBHOOK: 'Nhận trạng thái qua webhook',
  UPDATE_COD: 'Cập nhật tiền thu hộ',
  REDELIVERY: 'Giao lại',
  RETURN_COMMAND: 'Hoàn hàng',
  SETTLEMENT: 'Đối soát',
  CLAIM_TICKET: 'Khiếu nại',
};

export const CARRIER_LABEL: Record<string, string> = {
  GHN: 'Giao Hàng Nhanh',
  GHTK: 'Giao Hàng Tiết Kiệm',
  VIETTEL_POST: 'Viettel Post',
  JT: 'J&T Express',
};

/** "Chưa hỗ trợ" (evidence) and "Tạm thời không dùng được" (account) are never merged. */
export function stateLabel(item: CarrierFallbackItem): { text: string; tone: Tone } {
  if (item.state === 'API_READY') return { text: 'Dùng API', tone: 'ok' };
  if (item.state === 'UNSUPPORTED') return { text: 'Chưa hỗ trợ', tone: 'risk' };
  return { text: 'Tạm thời không dùng được', tone: 'warn' };
}

export const CHANNEL_LABEL: Record<CarrierFallbackItem['channel'], string> = {
  API: 'Dùng API',
  MANUAL: 'Làm thủ công trên cổng hãng',
  FILE: 'Trao đổi bằng file',
};

export const REASON_LABEL: Record<Reason, string> = {
  PARTNER_CONFIRMATION_REQUIRED: 'Hãng chưa xác nhận năng lực này cho đối tác.',
  UNVERIFIED: 'Chưa có bằng chứng hãng cung cấp API cho năng lực này.',
  ACCOUNT_NOT_VERIFIED: 'Tài khoản hãng chưa được xác minh cho thao tác này.',
  TEMPORARILY_UNAVAILABLE: 'Kết nối tới hãng đang gián đoạn.',
  ACCOUNT_INACTIVE: 'Tài khoản hãng đã hết hạn, bị thu hồi hoặc không hợp lệ.',
  OBSERVE_ONLY: 'Tài khoản hãng chỉ được cấp quyền theo dõi, không được thao tác.',
};

/**
 * The manual checklist for one non-API capability (AC-CAR-09-08). It never offers to resend the
 * request through the API; after an outage it asks to check the portal first, because a call
 * that timed out may already have reached the carrier.
 */
export function checklistSteps(item: CarrierFallbackItem, carrier: string): string[] {
  const portal = `cổng ${CARRIER_LABEL[carrier] ?? carrier}`;
  const action = CAPABILITY_LABEL[item.capability].toLowerCase();
  const steps: string[] = [];
  if (item.reason === 'TEMPORARILY_UNAVAILABLE')
    steps.push(
      `Kiểm tra trên ${portal} xem yêu cầu ${action} trước đó đã được hãng ghi nhận chưa, để không làm trùng.`
    );
  if (item.channel === 'FILE') {
    // Ship Dễ has no screen that takes a carrier statement yet (FEAT-IMP-04 B), so the file goes
    // to a person, unchanged.
    steps.push(`Tải file đối soát của kỳ cần đối chiếu từ ${portal}.`);
    steps.push('Lưu nguyên file đã tải, không sửa nội dung file.');
    steps.push(
      'Gửi file cho người phụ trách đối soát của cửa hàng; Ship Dễ chưa nhận file đối soát của hãng.'
    );
    steps.push(
      'Người phụ trách đối chiếu số liệu trong file với đơn và ghi chú chênh lệch nếu có.'
    );
    return steps;
  }
  steps.push(`Đăng nhập ${portal} bằng tài khoản của cửa hàng.`);
  steps.push(`Thực hiện ${action} trực tiếp trên ${portal}.`);
  steps.push('Ghi lại mã vận đơn hoặc mã yêu cầu mà hãng trả về.');
  steps.push('Gửi mã đó cho người phụ trách đơn; không gửi lại yêu cầu qua API.');
  return steps;
}

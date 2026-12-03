import type { CarrierCapability } from '@shipde/contracts';

/** Vietnamese labels for the FEAT-CAR-06 vocabulary; a code without a label is shown as-is. */
const CAPABILITY: Record<string, string> = {
  AUTHENTICATE: 'Xác thực tài khoản',
  SHOP_ACCESS: 'Truy cập cửa hàng',
  ADDRESS_MAPPING: 'Ánh xạ địa chỉ',
  SERVICEABILITY: 'Kiểm tra tuyến phục vụ',
  QUOTE: 'Báo giá',
  EDD: 'Ngày giao dự kiến',
  CREATE: 'Tạo vận đơn',
  LOOKUP_BY_CLIENT_REF: 'Tra cứu theo mã đơn của shop',
  UPDATE: 'Cập nhật vận đơn',
  CANCEL: 'Hủy vận đơn',
  LABEL: 'In nhãn',
  PICKUP: 'Hẹn lấy hàng',
  TRACKING_POLL: 'Tra cứu hành trình',
  STATUS_WEBHOOK: 'Nhận trạng thái qua webhook',
  UPDATE_COD: 'Cập nhật tiền thu hộ',
  REDELIVERY: 'Giao lại',
  RETURN: 'Hoàn hàng',
  SETTLEMENT_API: 'Đối soát qua API',
  CLAIM_TICKET: 'Khiếu nại',
};

const SUPPORT: Record<CarrierCapability['support'], { text: string; tone: Tone }> = {
  SUPPORTED: { text: 'Hỗ trợ', tone: 'ok' },
  UNSUPPORTED: { text: 'Không hỗ trợ', tone: 'risk' },
  PARTNER_CONFIRMATION_REQUIRED: { text: 'Cần hãng xác nhận', tone: 'warn' },
  TEMPORARILY_UNAVAILABLE: { text: 'Tạm thời không dùng được', tone: 'warn' },
};

const LEVEL: Record<CarrierCapability['evidence_level'], string> = {
  VERIFIED_OFFICIAL: 'Chính thức',
  VERIFIED_PARTNER: 'Đối tác xác nhận',
  COMMUNITY_INDICATION: 'Nguồn cộng đồng',
  UNVERIFIED: 'Chưa kiểm chứng',
};

const SOURCE: Record<CarrierCapability['source'], string> = {
  CATALOG_DEFAULT: 'Ma trận năng lực của hãng',
  CONNECTION_TEST: 'Kiểm tra kết nối',
  CARRIER_CALL: 'Lệnh gọi hãng thực tế',
  PARTNER_CONFIRMATION: 'Hãng xác nhận cho tài khoản',
  OFFICIAL_DOCUMENTATION: 'Tài liệu công khai của hãng',
};

export const ENVIRONMENT_LABEL: Record<string, string> = {
  sandbox: 'Thử nghiệm (sandbox)',
  production: 'Thật (production)',
};

export type Tone = 'ok' | 'warn' | 'risk' | 'info';

export const capabilityLabel = (code: string) =>
  Object.hasOwn(CAPABILITY, code) ? CAPABILITY[code] : code;
export const supportLabel = (s: CarrierCapability['support']) => SUPPORT[s];
export const levelLabel = (l: CarrierCapability['evidence_level']) => LEVEL[l];
export const sourceLabel = (s: CarrierCapability['source']) => SOURCE[s];

/**
 * D10.2: the verification column. Only `verified_for_account` earns "verified"; catalog defaults
 * and public documentation prove feasibility only; other account observations are not proof.
 */
export function verificationLabel(c: CarrierCapability): { text: string; tone: Tone } {
  if (c.verified_for_account) return { text: 'Đã xác minh cho tài khoản', tone: 'ok' };
  if (c.source === 'CATALOG_DEFAULT' || c.source === 'OFFICIAL_DOCUMENTATION')
    return { text: 'Chỉ theo tài liệu, chưa xác minh', tone: 'info' };
  return { text: 'Đã ghi nhận, chưa đủ để xác minh', tone: 'warn' };
}

const TIME = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

export const observedLabel = (iso: string | null) =>
  iso === null ? 'Chưa ghi nhận' : TIME.format(new Date(iso));

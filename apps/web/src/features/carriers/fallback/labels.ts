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

export type StepKind =
  | 'login'
  | 'lookup'
  | 'check'
  | 'stop_if_found'
  | 'stop_if_blocked'
  | 'act'
  | 'record'
  | 'handoff'
  | 'download'
  | 'keep'
  | 'reconcile';
export interface Step {
  kind: StepKind;
  text: string;
}

const HANDOFF = 'Gửi kết quả cho người phụ trách đơn; không gửi lại yêu cầu qua API.';
type Portal = (portal: string) => string;

/** Read-only capabilities: look the answer up on the portal and pass it on. Nothing changes. */
const LOOKUP: Partial<Record<Capability, Portal>> = {
  ADDRESS_MAPPING: (p) =>
    `Tra địa chỉ người nhận trên ${p} và ghi lại tỉnh/thành, quận/huyện, phường/xã theo danh mục của hãng.`,
  SERVICEABILITY: (p) =>
    `Kiểm tra trên ${p} xem hãng có phục vụ tuyến từ kho gửi đến địa chỉ nhận không và ghi lại kết quả.`,
  LIVE_QUOTE: (p) =>
    `Dùng công cụ tính phí trên ${p} với địa chỉ gửi, địa chỉ nhận, khối lượng và kích thước kiện hàng; ghi lại phí của từng dịch vụ.`,
  EDD_SLA: (p) =>
    `Xem thời gian giao dự kiến của dịch vụ cho tuyến này trên ${p} và ghi lại ngày giao dự kiến.`,
  LOOKUP_BY_REFERENCE: (p) =>
    `Tìm trên ${p} theo mã đơn của cửa hàng và ghi lại mã vận đơn tìm được, hoặc ghi rõ là chưa có vận đơn.`,
  LABEL: (p) =>
    `Mở vận đơn trên ${p} theo mã vận đơn rồi tải hoặc in nhãn có sẵn; không tạo vận đơn mới chỉ để lấy nhãn.`,
  TRACKING_POLLING: (p) =>
    `Tra vận đơn trên ${p} theo mã vận đơn và ghi lại trạng thái hiện tại cùng hành trình gần nhất.`,
  // A status webhook is pushed into Ship Dễ; nobody can receive it on the portal. The manual
  // equivalent is reading the shipment's current status there.
  STATUS_WEBHOOK: (p) =>
    `Tra trên ${p} trạng thái hiện tại của vận đơn theo mã vận đơn và ghi lại trạng thái cùng thời điểm cập nhật.`,
};

interface Action {
  /** Looks for an earlier result: a request that timed out may still have reached the carrier. */
  check: string;
  /** Stops when that result exists. */
  found: string;
  /** Stops when the carrier no longer allows the action. */
  blocked?: string;
  /** Runs only when no earlier result exists. */
  act: Portal;
  record: string;
}

/** Capabilities that change something at the carrier: check first, stop if done, then act. */
const ACTION: Partial<Record<Capability, Action>> = {
  CREATE_SHIPMENT: {
    check: 'Tìm theo mã đơn của cửa hàng xem đơn này đã có vận đơn trên cổng hãng chưa.',
    found: 'Nếu đã có vận đơn: ghi lại mã vận đơn đó và dừng lại, không tạo vận đơn mới.',
    act: (p) => `Chỉ khi chưa có vận đơn: tạo vận đơn cho đơn này trên ${p}.`,
    record: 'Ghi lại mã vận đơn hãng trả về.',
  },
  UPDATE_SHIPMENT: {
    check: 'Mở vận đơn theo mã vận đơn và xem thông tin cần sửa đã được cập nhật chưa.',
    found: 'Nếu thông tin đã đúng: ghi lại mã vận đơn và dừng lại, không sửa lại.',
    act: (p) => `Chỉ khi thông tin chưa được cập nhật: sửa thông tin vận đơn trên ${p}.`,
    record: 'Ghi lại mã vận đơn và nội dung đã sửa.',
  },
  CANCEL_BEFORE_PICKUP: {
    check: 'Mở vận đơn theo mã vận đơn và xem trạng thái hiện tại.',
    found: 'Nếu vận đơn đã ở trạng thái hủy: ghi lại mã vận đơn và dừng lại, không hủy lại.',
    blocked:
      'Nếu hãng đã lấy hàng: dừng lại, vận đơn không còn hủy được; báo người phụ trách đơn để xử lý hoàn hàng.',
    act: (p) => `Chỉ khi vận đơn chưa hủy và chưa lấy hàng: hủy vận đơn trên ${p}.`,
    record: 'Ghi lại mã vận đơn và trạng thái hủy hãng hiển thị.',
  },
  PICKUP: {
    check: 'Mở vận đơn theo mã vận đơn và xem đã có lịch hẹn lấy hàng chưa.',
    found: 'Nếu đã có lịch hẹn lấy hàng: ghi lại thời gian hẹn và dừng lại, không hẹn thêm.',
    act: (p) => `Chỉ khi chưa có lịch hẹn: hẹn lấy hàng cho vận đơn trên ${p}.`,
    record: 'Ghi lại thời gian hẹn và mã hẹn lấy hàng hãng trả về, nếu có.',
  },
  UPDATE_COD: {
    check: 'Mở vận đơn theo mã vận đơn và xem tiền thu hộ hiện tại đã là số tiền mới chưa.',
    found: 'Nếu tiền thu hộ đã đúng số mới: ghi lại mã vận đơn và dừng lại, không sửa lại.',
    act: (p) => `Chỉ khi tiền thu hộ chưa đúng: sửa tiền thu hộ của vận đơn trên ${p}.`,
    record: 'Ghi lại mã vận đơn và số tiền thu hộ hãng hiển thị sau khi sửa.',
  },
  REDELIVERY: {
    check: 'Mở vận đơn theo mã vận đơn và xem đã có yêu cầu giao lại chưa.',
    found: 'Nếu đã có yêu cầu giao lại: ghi lại mã vận đơn và dừng lại, không gửi thêm yêu cầu.',
    act: (p) => `Chỉ khi chưa có yêu cầu giao lại: gửi yêu cầu giao lại trên ${p}.`,
    record: 'Ghi lại mã vận đơn và mã yêu cầu giao lại hãng trả về, nếu có.',
  },
  RETURN_COMMAND: {
    check: 'Mở vận đơn theo mã vận đơn và xem đã có yêu cầu hoàn hàng chưa.',
    found: 'Nếu đã có yêu cầu hoàn hàng: ghi lại mã vận đơn và dừng lại, không gửi thêm yêu cầu.',
    act: (p) => `Chỉ khi chưa có yêu cầu hoàn hàng: gửi yêu cầu hoàn hàng trên ${p}.`,
    record: 'Ghi lại mã vận đơn và mã yêu cầu hoàn hàng hãng trả về, nếu có.',
  },
  CLAIM_TICKET: {
    check: 'Tìm trong mục khiếu nại theo mã vận đơn xem đã có khiếu nại cho vận đơn này chưa.',
    found: 'Nếu đã có khiếu nại: ghi lại mã khiếu nại đó và dừng lại, không tạo khiếu nại mới.',
    act: (p) => `Chỉ khi chưa có khiếu nại: tạo khiếu nại cho vận đơn trên ${p}.`,
    record: 'Ghi lại mã khiếu nại hãng trả về.',
  },
};

/**
 * The manual checklist for one non-API capability (AC-CAR-09-08). It never offers to resend the
 * request through the API. Every step that changes something at the carrier is conditional, for
 * every reason: the operator first checks the portal for an earlier result and stops when it
 * exists, because a call that timed out may already have reached the carrier.
 */
export function checklist(item: CarrierFallbackItem, carrier: string): Step[] {
  const portal = `cổng ${CARRIER_LABEL[carrier] ?? carrier}`;
  const login: Step = { kind: 'login', text: `Đăng nhập ${portal} bằng tài khoản của cửa hàng.` };
  if (item.channel === 'FILE')
    // Ship Dễ has no screen that takes a carrier statement yet (FEAT-IMP-04 B), so the file goes
    // to a person, unchanged. Downloading a statement changes nothing at the carrier.
    return [
      login,
      { kind: 'download', text: `Tải file đối soát của kỳ cần đối chiếu từ ${portal}.` },
      { kind: 'keep', text: 'Lưu nguyên file đã tải, không sửa nội dung file.' },
      {
        kind: 'handoff',
        text: 'Gửi file cho người phụ trách đối soát của cửa hàng; Ship Dễ chưa nhận file đối soát của hãng.',
      },
      {
        kind: 'reconcile',
        text: 'Người phụ trách đối chiếu số liệu trong file với đơn và ghi chú chênh lệch nếu có.',
      },
    ];
  const handoff: Step = { kind: 'handoff', text: HANDOFF };
  const lookup = LOOKUP[item.capability];
  if (lookup) return [login, { kind: 'lookup', text: lookup(portal) }, handoff];
  const action = ACTION[item.capability];
  if (!action) return [login, handoff];
  return [
    login,
    { kind: 'check', text: action.check },
    { kind: 'stop_if_found', text: action.found },
    ...(action.blocked ? [{ kind: 'stop_if_blocked' as const, text: action.blocked }] : []),
    { kind: 'act', text: action.act(portal) },
    { kind: 'record', text: action.record },
    handoff,
  ];
}

export function checklistSteps(item: CarrierFallbackItem, carrier: string): string[] {
  return checklist(item, carrier).map((s) => s.text);
}

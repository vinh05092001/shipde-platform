import type { ShipmentTracking } from '@shipde/contracts';

type Status = ShipmentTracking['current_status'];
type Freshness = ShipmentTracking['freshness']['state'];

export const CARRIER_LABEL: Record<ShipmentTracking['carrier_code'], string> = {
  GHN: 'GHN',
  GHTK: 'GHTK',
  VIETTEL_POST: 'Viettel Post',
  JT: 'J&T Express',
};

export const STATUS_LABEL: Record<Status, string> = {
  DRAFT: 'Nháp',
  PICKING: 'Đang lấy hàng',
  IN_TRANSIT: 'Đang vận chuyển',
  OUT_FOR_DELIVERY: 'Đang giao hàng',
  DELIVERED: 'Đã giao',
  RETURNING: 'Đang hoàn',
  RETURNED: 'Đã hoàn',
  CANCELLED: 'Đã huỷ',
  LOST: 'Thất lạc',
  DAMAGED: 'Hư hỏng',
};

/** Freshness (D4 of FEAT-TRK-04): label and DESIGN.md badge; never colour alone. */
export const FRESHNESS_BADGE: Record<Freshness, { label: string; className: string }> = {
  FRESH: { label: 'Thông tin mới', className: 'badge-ok' },
  STALE: { label: 'Có thể đã cũ', className: 'badge-warn' },
  FINAL: { label: 'Đã kết thúc hành trình', className: 'badge-info' },
  NO_EVENTS: { label: 'Chưa có tin từ hãng', className: 'badge-warn' },
};

const SOURCE_LABEL: Record<string, string> = {
  WEBHOOK: 'Hãng gửi về (webhook)',
  POLLING: 'Hệ thống hỏi hãng (polling)',
};

/** Known event sources get a label; any other value is shown as received, as text. */
export const sourceLabel = (source: string) =>
  Object.hasOwn(SOURCE_LABEL, source) ? SOURCE_LABEL[source] : source;

const BUSINESS_TIME = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

/** A recorded instant shown in the business timezone (Asia/Ho_Chi_Minh). */
export const formatTime = (iso: string) => BUSINESS_TIME.format(new Date(iso));

/**
 * How long before the server's read time (`evaluated_at`) the last carrier news arrived. The
 * browser clock is never used, so a wrong local clock cannot make old news look recent.
 */
export function ageText(lastReceived: string, evaluatedAt: string): string {
  const minutes = Math.floor((Date.parse(evaluatedAt) - Date.parse(lastReceived)) / 60000);
  if (minutes < 1) return 'vừa xong';
  if (minutes < 60) return `${minutes} phút trước`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} giờ trước`;
  return `${Math.floor(hours / 24)} ngày trước`;
}

export function freshnessNote(tracking: ShipmentTracking): string {
  const hours = tracking.freshness.stale_after_hours;
  switch (tracking.freshness.state) {
    case 'NO_EVENTS':
      return 'Ship Dễ chưa nhận sự kiện nào từ hãng cho vận đơn này. Trạng thái đang hiển thị là trạng thái lưu trên vận đơn.';
    case 'STALE':
      return `Đã hơn ${hours} giờ chưa nhận tin mới từ hãng. Hãy kiểm tra trực tiếp với hãng trước khi báo khách.`;
    case 'FINAL':
      return 'Vận đơn đã ở trạng thái cuối, không chờ thêm cập nhật hành trình.';
    default:
      return `Đã nhận tin từ hãng trong vòng ${hours} giờ qua.`;
  }
}

import type { SupportSummary } from './support-api';

export const STATUS: Record<SupportSummary['status'], { label: string; badge: string }> = {
  OPEN: { label: 'Mới tiếp nhận', badge: 'badge-info' },
  IN_PROGRESS: { label: 'Đang xử lý', badge: 'badge-warn' },
  WAITING_FOR_SHOP: { label: 'Chờ shop phản hồi', badge: 'badge-warn' },
  RESOLVED: { label: 'Đã giải quyết', badge: 'badge-ok' },
};

export const CONTEXT: Record<SupportSummary['context_type'], string> = {
  NONE: 'Không gắn với đơn hay chứng từ',
  ORDER: 'Đơn hàng',
  SHIPMENT: 'Vận đơn',
  STATEMENT: 'Bảng đối soát',
  CLAIM: 'Hồ sơ bồi thường',
  DISCREPANCY: 'Chênh lệch đối soát',
};

const format = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Times are shown in Asia/Ho_Chi_Minh. */
export const when = (iso: string) => format.format(new Date(iso));

import type { ExceptionStatusGroup, ExceptionWorkItem } from '@shipde/contracts';
import type { StatusTone } from '@/components/ui/StatusBadge';
import { formatVietnamTime, parseTimestamp, wholeMinutesBetween } from './timestamp';

/** Left out of the default list by the API (FEAT-EXC-02 D3); shown only when asked for by name. */
export const FINISHED: readonly string[] = ['RESCUED', 'RETURNED', 'UNRESOLVED'];

export type StatusGroup = ExceptionStatusGroup;

/**
 * The workbox tabs (FEAT-EXC-02 D20) with the states each lists; `null` is the API default set
 * (every state but FINISHED). Order is the tab order.
 */
export const STATUS_GROUPS: Record<
  StatusGroup,
  { label: string; states: readonly ExceptionWorkItem['status'][] | null }
> = {
  NEEDS_ACTION: { label: 'Cần xử lý', states: null },
  WAITING_REATTEMPT: {
    label: 'Chờ giao lại',
    states: ['REATTEMPT_REQUESTED', 'WAITING_REATTEMPT'],
  },
  RESCUED: { label: 'Đã cứu', states: ['RESCUED'] },
  RETURNS: { label: 'Hoàn hàng', states: ['RETURNING', 'RETURNED'] },
  ALL: { label: 'Tất cả', states: null },
};

export const TYPE_LABEL: Record<ExceptionWorkItem['exception_type'], string> = {
  PICKUP_DELAY: 'Chậm lấy hàng',
  STUCK_IN_TRANSIT: 'Kẹt khi vận chuyển',
  DELIVERY_FAIL: 'Giao thất bại',
  STATUS_MISMATCH: 'Lệch trạng thái',
};

export const STATUS_LABEL: Record<ExceptionWorkItem['status'], string> = {
  OPEN: 'Mới mở',
  ASSIGNED: 'Đã giao người xử lý',
  CONTACTING: 'Đang liên hệ',
  WAITING_CUSTOMER: 'Chờ người nhận',
  REATTEMPT_REQUESTED: 'Đã yêu cầu giao lại',
  WAITING_REATTEMPT: 'Chờ giao lại',
  RESCUED: 'Đã cứu đơn',
  RETURNING: 'Đang hoàn',
  RETURNED: 'Đã hoàn',
  UNRESOLVED: 'Không xử lý được',
};

export const SHIPMENT_STATUS_LABEL: Record<ExceptionWorkItem['shipment_status'], string> = {
  DRAFT: 'Nháp',
  PICKING: 'Đang lấy hàng',
  IN_TRANSIT: 'Đang vận chuyển',
  OUT_FOR_DELIVERY: 'Đang giao',
  DELIVERED: 'Đã giao',
  RETURNING: 'Đang hoàn',
  RETURNED: 'Đã hoàn',
  CANCELLED: 'Đã huỷ',
  LOST: 'Thất lạc',
  DAMAGED: 'Hư hỏng',
};

export const CARRIER_LABEL: Record<ExceptionWorkItem['carrier_code'], string> = {
  GHN: 'GHN',
  GHTK: 'GHTK',
  VIETTEL_POST: 'Viettel Post',
  JT: 'J&T Express',
};

/** Colour is always paired with the label text (DESIGN.md §1). */
export const DUE_BADGE: Record<
  ExceptionWorkItem['due_state'],
  { label: string; className: string }
> = {
  OVERDUE: { label: 'Quá hạn', className: 'badge-risk' },
  DUE_SOON: { label: 'Sắp đến hạn', className: 'badge-warn' },
  ON_TRACK: { label: 'Còn hạn', className: 'badge-ok' },
};

/** Deadline in Vietnam time; '—' for a value the parser rejects (never throws). */
export const formatDateTime = (iso: string) => formatVietnamTime(iso);

/** Integer VND with Vietnamese digit grouping; the API already guarantees 0..MAX_SAFE_INTEGER. */
export const formatCod = (amount: number) => `${amount.toLocaleString('vi-VN')} ₫`;

/**
 * Case age at the server's evaluation time, never the browser clock: the floor of the exact
 * difference in whole minutes (no rounding of fractional seconds), 0 when not positive (D8).
 */
export function formatAge(createdAt: string, evaluatedAt: string): string {
  const [created, evaluated] = [parseTimestamp(createdAt), parseTimestamp(evaluatedAt)];
  if (created === null || evaluated === null) return '—';
  const minutes = Math.max(0, wholeMinutesBetween(created, evaluated));
  if (minutes < 60) return `${minutes} phút`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} giờ`;
  return `${Math.floor(hours / 24)} ngày ${hours % 24} giờ`;
}

/**
 * Time left to the deadline at the server's evaluation time (D6 clock), in plain words:
 * "Quá hạn 2 giờ" or "Còn 45 phút". '—' for a value the parser rejects.
 */
export function formatDueIn(deadlineAt: string, evaluatedAt: string): string {
  const [deadline, evaluated] = [parseTimestamp(deadlineAt), parseTimestamp(evaluatedAt)];
  if (deadline === null || evaluated === null) return '—';
  const left = wholeMinutesBetween(evaluated, deadline);
  const span = (minutes: number) => {
    if (minutes < 60) return `${minutes} phút`;
    const hours = Math.floor(minutes / 60);
    return hours < 24 ? `${hours} giờ` : `${Math.floor(hours / 24)} ngày ${hours % 24} giờ`;
  };
  return left > 0 ? `Còn ${span(left)}` : `Quá hạn ${span(-left)}`;
}

/** The same time left, short for a table cell: "trễ 1g", "còn 45ph", "còn 2n 1g". */
export function formatDueShort(deadlineAt: string, evaluatedAt: string): string {
  const [deadline, evaluated] = [parseTimestamp(deadlineAt), parseTimestamp(evaluatedAt)];
  if (deadline === null || evaluated === null) return '—';
  const left = wholeMinutesBetween(evaluated, deadline);
  const minutes = Math.abs(left);
  let span = `${minutes}ph`;
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    span = hours < 24 ? `${hours}g` : `${Math.floor(hours / 24)}n ${hours % 24}g`;
  }
  return left > 0 ? `còn ${span}` : `trễ ${span}`;
}

/** Short carrier mark for the chip beside a waybill; the full name goes in its tooltip. */
export const CARRIER_SHORT: Record<ExceptionWorkItem['carrier_code'], string> = {
  GHN: 'GHN',
  GHTK: 'GHTK',
  VIETTEL_POST: 'VTP',
  JT: 'J&T',
};

/** Short type labels for a table cell, lower case after the icon. */
export const TYPE_SHORT: Record<ExceptionWorkItem['exception_type'], string> = {
  PICKUP_DELAY: 'Chậm lấy hàng',
  STUCK_IN_TRANSIT: 'Kẹt vận chuyển',
  DELIVERY_FAIL: 'Giao thất bại',
  STATUS_MISMATCH: 'Lệch trạng thái',
};

/**
 * Case state pill tone (design review): needs action (risk), being worked (info), waiting on the
 * customer or a redelivery (warn), rescued (ok), returned (neutral), unresolved (risk).
 */
/** Case state → shared StatusBadge tone: new risk, being handled warn/info, rescued ok, returns neutral. */
export const STATUS_TONE: Record<ExceptionWorkItem['status'], StatusTone> = {
  OPEN: 'risk',
  ASSIGNED: 'info',
  CONTACTING: 'warn',
  WAITING_CUSTOMER: 'warn',
  REATTEMPT_REQUESTED: 'warn',
  WAITING_REATTEMPT: 'warn',
  RESCUED: 'ok',
  RETURNING: 'neutral',
  RETURNED: 'neutral',
  UNRESOLVED: 'risk',
};

type Item = ExceptionWorkItem;
/** The closed value sets, taken from the label tables so each value has exactly one label. */
export const TYPES = Object.keys(TYPE_LABEL) as Item['exception_type'][];
export const STATUSES = Object.keys(STATUS_LABEL) as Item['status'][];
export const SHIPMENT_STATUSES = Object.keys(SHIPMENT_STATUS_LABEL);
export const CARRIERS = Object.keys(CARRIER_LABEL) as Item['carrier_code'][];
export const DUE_STATES = Object.keys(DUE_BADGE) as Item['due_state'][];

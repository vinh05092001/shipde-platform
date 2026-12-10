import { capabilityOffMessage } from '@/features/shop-entitlements/capability-off';
import type { CarrierPerformance, CarrierPerformanceRow } from '@shipde/contracts';
import { formatAmount, formatVnd } from '../audit-findings/labels';
import type { ReportFailureKind, WindowFieldIssue, WindowIssueCode } from './api';

export { formatAmount, formatVnd };

export const CARRIER_LABEL: Record<CarrierPerformanceRow['carrier_code'], string> = {
  GHN: 'GHN',
  GHTK: 'GHTK',
  VIETTEL_POST: 'Viettel Post',
  JT: 'J&T Express',
};

export const SCOPE_META: Record<
  CarrierPerformance['scope'],
  { label: string; description: string; badgeClass: string }
> = {
  SHOP: {
    label: 'Phạm vi: Toàn shop',
    description: 'Số liệu tổng hợp toàn bộ vận đơn không ở trạng thái nháp của shop trong kỳ.',
    badgeClass: 'badge-info',
  },
  GRANTED: {
    label: 'Phạm vi: Kho & chi nhánh được cấp quyền',
    description: 'Chỉ tính các vận đơn thuộc chi nhánh và kho hàng bạn được phân quyền xem.',
    badgeClass: 'badge-warn',
  },
};

export const FAILURE_TEXT: Record<ReportFailureKind, string> = {
  expired:
    'Phiên đăng nhập này đã hết hạn hoặc được thay thế ở thẻ khác. Tải lại trang để tiếp tục.',
  forbidden:
    'Tài khoản của bạn chưa có quyền theo dõi và xem báo cáo hiệu suất hãng (shipment:track_exceptions). Dữ liệu không thay đổi.',
  capability_off: capabilityOffMessage('CARRIER_PERFORMANCE_READ'),
  validation:
    'Khoảng ngày yêu cầu không hợp lệ theo quy tắc báo cáo. Kiểm tra lại ngày bắt đầu và ngày kết thúc rồi thử lại.',
  busy: 'Hệ thống báo cáo đang bận hoặc tạm thời gián đoạn. Không có dữ liệu nào bị thay đổi; hãy thử lại sau ít giây.',
  unavailable:
    'Chưa tải được báo cáo hiệu suất hãng hoặc phản hồi không đúng định dạng hợp đồng. Không có dữ liệu nào bị thay đổi; hãy thử lại.',
};

const ISSUE_TEXT: Record<WindowIssueCode, (field: WindowFieldIssue['field']) => string> = {
  INVALID_DATE: (field) =>
    field === 'from'
      ? 'Ngày bắt đầu không hợp lệ. Dùng ngày lịch thực dạng YYYY-MM-DD.'
      : field === 'to'
        ? 'Ngày kết thúc không hợp lệ. Dùng ngày lịch thực dạng YYYY-MM-DD.'
        : 'Tham số ngày báo cáo không hợp lệ.',
  OUT_OF_RANGE: (field) =>
    field === 'from'
      ? 'Ngày bắt đầu chỉ hỗ trợ từ 01/01/1970 trở đi.'
      : 'Ngày kết thúc chỉ hỗ trợ từ 01/01/1970 trở đi.',
  AFTER_TO: () => 'Ngày bắt đầu không được sau ngày kết thúc.',
  IN_FUTURE: () => 'Ngày bắt đầu không được lớn hơn ngày hôm nay (theo giờ Việt Nam).',
  RANGE_TOO_LONG: () => 'Khoảng thời gian báo cáo tối đa 92 ngày cho mỗi lần xem.',
  UNKNOWN_PARAMETER: () => 'Yêu cầu chứa tham số lọc không được hỗ trợ.',
};

export function describeWindowIssue(issue: WindowFieldIssue): string {
  return ISSUE_TEXT[issue.code](issue.field);
}

/** Exact integer grouping with dots, consistent across every JS runtime and locale. */
export function formatCount(value: number): string {
  const sign = value < 0 ? '-' : '';
  const digits = String(Math.abs(value));
  return `${sign}${digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;
}

/**
 * Formats integer basis points (0..10000) as Vietnamese percentage text (e.g. 8525 -> "85,25%").
 * Null renders as "—", never "0%" (business rule: zero denominator means unmeasured).
 */
export function formatBps(bps: number | null): string {
  if (bps === null) return '—';
  const whole = Math.trunc(bps / 100);
  const fraction = String(Math.abs(bps % 100)).padStart(2, '0');
  return `${whole},${fraction}%`;
}

/** Formats YYYY-MM-DD as DD/MM/YYYY without time-zone shifting. */
export function formatDate(isoDate: string): string {
  const [year, month, day] = isoDate.split('-');
  if (!year || !month || !day) return isoDate;
  return `${day}/${month}/${year}`;
}

export interface VarianceDisplay {
  amountText: string;
  directionLabel: string;
  badgeClass: string;
}

/**
 * Semantic presentation for integer VND fee variance (charged - quoted).
 * Always pairs status color with explicit Vietnamese text (never color alone).
 */
export function formatVariance(cost: CarrierPerformanceRow['cost']): VarianceDisplay {
  if (cost.charged_shipments === 0) {
    return {
      amountText: '—',
      directionLabel: 'Chưa có cước hãng',
      badgeClass: 'badge-info',
    };
  }
  if (cost.fee_variance_total > 0) {
    return {
      amountText: formatAmount(cost.fee_variance_total),
      directionLabel: 'Cao hơn báo giá',
      badgeClass: 'badge-risk',
    };
  }
  if (cost.fee_variance_total < 0) {
    return {
      amountText: formatAmount(cost.fee_variance_total),
      directionLabel: 'Thấp hơn báo giá',
      badgeClass: 'badge-ok',
    };
  }
  return {
    amountText: formatVnd(0),
    directionLabel: 'Khớp báo giá',
    badgeClass: 'badge-info',
  };
}

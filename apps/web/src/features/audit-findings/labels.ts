import type { AuditFinding } from '@shipde/contracts';

type Status = AuditFinding['status'];
type Metric = AuditFinding['evidence']['metric'];

/** Finding status (A1 `AuditFindingStatus`) with a DESIGN.md badge; never colour alone. */
export const STATUS_BADGE: Record<Status, { label: string; className: string }> = {
  OPEN: { label: 'Đang mở', className: 'badge-warn' },
  CONFIRMED: { label: 'Đã xác nhận', className: 'badge-risk' },
  DISPUTED: { label: 'Đang khiếu nại', className: 'badge-info' },
  WAIVED: { label: 'Đã bỏ qua', className: 'badge-info' },
  CARRIED_FORWARD: { label: 'Chuyển kỳ sau', className: 'badge-info' },
  RESOLVED: { label: 'Đã xử lý', className: 'badge-ok' },
};

/** Integer grouping with dots (vi-VN), exact for every safe integer; no Intl rounding. */
function group(n: number): string {
  const digits = String(Math.abs(n));
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** D10: integer VND, e.g. `1.234.567 ₫`. */
export const formatVnd = (n: number) => `${n < 0 ? '-' : ''}${group(n)} ₫`;

/** D10: the recorded signed difference, with an explicit sign. */
export const formatAmount = (n: number) => (n > 0 ? `+${formatVnd(n)}` : formatVnd(n));

/** D10: a figure in the metric's unit; null is "—" (the rule or the record has none). */
export function formatFigure(metric: Metric, value: number | null): string {
  if (value === null) return '—';
  if (metric === 'WEIGHT_G') return `${group(value)} g`;
  if (metric === 'STATEMENT_ROW') return group(value);
  return formatVnd(value);
}

export const METRIC_LABEL: Record<Metric, string> = {
  WEIGHT_G: 'Khối lượng (gam)',
  FEE_VND: 'Cước phí (VND)',
  COD_VND: 'Tiền thu hộ (VND)',
  STATEMENT_ROW: 'Dòng đối soát',
};

/** Where the observed figure came from (D3 of A1). */
export function observedSource(evidence: AuditFinding['evidence']): string {
  const row = evidence.statement_row;
  if (evidence.observed_source === 'STATEMENT_ROW')
    return row ? `Dòng ${row.line_number} trên đối soát của hãng` : 'Dòng đối soát của hãng';
  if (evidence.observed_source === 'SHIPMENT') return 'Số liệu lưu trên vận đơn';
  return 'Không có số liệu từ hãng';
}

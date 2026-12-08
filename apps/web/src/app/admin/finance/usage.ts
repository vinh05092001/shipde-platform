import type { components } from '@shipde/contracts';

export type Usage = components['schemas']['AdminFinanceUsage'];
export const zone = 'Asia/Ho_Chi_Minh';
export const labels = {
  EMPTY: 'Trống',
  COMPLETE: 'Đủ đơn giá',
  PARTIAL: 'Thiếu một phần',
  UNPRICED: 'Chưa có giá',
};
export const monthPattern = /^[2-9]\d{3}-(0[1-9]|1[0-2])$/;
export function currentMonth() {
  const parts = new Intl.DateTimeFormat('en', {
    year: 'numeric',
    month: '2-digit',
    timeZone: zone,
  }).formatToParts(new Date());
  return (
    parts.find((p) => p.type === 'year')!.value + '-' + parts.find((p) => p.type === 'month')!.value
  );
}
export function checkUsage(d: Usage, period: string) {
  const units = [
    d.charges,
    d.waivers,
    d.reinstatements,
    d.total_lines,
    d.priced_lines,
    d.unpriced_lines,
  ];
  const amounts = [d.gross_charge_vnd, d.waiver_vnd, d.reinstatement_vnd];
  const expected = !d.total_lines
    ? 'EMPTY'
    : !d.unpriced_lines
      ? 'COMPLETE'
      : d.priced_lines
        ? 'PARTIAL'
        : 'UNPRICED';
  const accounts = [
    d.gross_recognized_revenue_vnd,
    d.recognized_adjustments_vnd,
    d.net_recognized_revenue_vnd,
    d.direct_cost_vnd,
  ];
  const [year, month] = period.split('-').map(Number);
  return (
    d.period === period &&
    d.scope === 'AUTHORIZED_AGGREGATE' &&
    d.timezone === zone &&
    Number.isFinite(Date.parse(d.observed_at)) &&
    Date.parse(d.start_inclusive) === Date.UTC(year, month - 1, 1, -7) &&
    Date.parse(d.end_exclusive) === Date.UTC(year, month, 1, -7) &&
    d.audit_capture_coverage === 'UNKNOWN' &&
    d.coverage === expected &&
    units.every((n) => Number.isSafeInteger(n) && n >= 0) &&
    d.charges + d.waivers + d.reinstatements === d.total_lines &&
    d.priced_lines + d.unpriced_lines === d.total_lines &&
    d.net_units === d.charges - d.waivers + d.reinstatements &&
    amounts.every((n, i) =>
      units[i] === 0
        ? n === 0
        : n === null
          ? d.unpriced_lines > 0
          : Number.isSafeInteger(n) && n >= 0
    ) &&
    (d.unpriced_lines > 0
      ? d.net_usage_vnd === null && amounts.includes(null)
      : Number.isSafeInteger(d.net_usage_vnd) &&
        d.net_usage_vnd === d.gross_charge_vnd! - d.waiver_vnd! + d.reinstatement_vnd!) &&
    accounts.every((a) => a.value === null && a.reason === 'SOURCE_ABSENT') &&
    d.gross_profit_vnd.value === null &&
    d.gross_profit_vnd.reason === 'INPUTS_UNAVAILABLE'
  );
}

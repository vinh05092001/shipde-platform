import type { components } from '@shipde/contracts';
import { USAGE_TIMEZONE, type UsageQuery } from '../billing/usage-ledger';
import { vnd } from '../billing/usage-price';

export type Group = { kind: string; lines: bigint; priced: bigint; amount: bigint };
export function usagePreview(
  q: UsageQuery,
  observed: Date,
  groups: Group[]
): components['schemas']['AdminFinanceUsage'] {
  function component(kind: string) {
    const row = groups.find((group) => group.kind === kind);
    if (!row) return { lines: 0n, priced: 0n, amount: 0n };
    if (row.priced > row.lines || row.priced < 0n || row.amount < 0n)
      throw new Error('Invalid usage aggregate');
    vnd(row.amount);
    return {
      lines: row.lines,
      priced: row.priced,
      amount: row.lines === row.priced ? row.amount : null,
    };
  }
  const charges = component('CHARGE');
  const waivers = component('WAIVER');
  const reinstatements = component('REINSTATEMENT');
  const total_lines = vnd(charges.lines + waivers.lines + reinstatements.lines);
  const priced_lines = vnd(charges.priced + waivers.priced + reinstatements.priced);
  const amount = (value: bigint | null) => (value === null ? null : vnd(value));
  const absent = { value: null, reason: 'SOURCE_ABSENT' } as const;
  return {
    period: q.period,
    timezone: USAGE_TIMEZONE,
    scope: 'AUTHORIZED_AGGREGATE',
    observed_at: observed.toISOString(),
    start_inclusive: q.from.toISOString(),
    end_exclusive: q.to.toISOString(),
    charges: vnd(charges.lines),
    waivers: vnd(waivers.lines),
    reinstatements: vnd(reinstatements.lines),
    net_units: vnd(charges.lines - waivers.lines + reinstatements.lines),
    priced_lines,
    total_lines,
    unpriced_lines: total_lines - priced_lines,
    coverage: !total_lines
      ? 'EMPTY'
      : total_lines === priced_lines
        ? 'COMPLETE'
        : priced_lines
          ? 'PARTIAL'
          : 'UNPRICED',
    audit_capture_coverage: 'UNKNOWN',
    gross_charge_vnd: amount(charges.amount),
    waiver_vnd: amount(waivers.amount),
    reinstatement_vnd: amount(reinstatements.amount),
    net_usage_vnd:
      charges.amount === null || waivers.amount === null || reinstatements.amount === null
        ? null
        : vnd(charges.amount - waivers.amount + reinstatements.amount),
    gross_recognized_revenue_vnd: absent,
    recognized_adjustments_vnd: absent,
    net_recognized_revenue_vnd: absent,
    direct_cost_vnd: absent,
    gross_profit_vnd: { value: null, reason: 'INPUTS_UNAVAILABLE' },
  };
}

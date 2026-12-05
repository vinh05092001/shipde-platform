import type { FeeDiscrepancyReport } from '@shipde/contracts';
import { divide } from '../rate-versions/rate-calculation';

/**
 * FEAT-AUD-03 A2: the VAT a statement line should carry, from the VAT terms of the approved rate
 * versions covering the shipment (D8-D10). Pure functions only (no I/O, no clock).
 */
export type VatRule = FeeDiscrepancyReport['vat_rule'];
type VatRounding = NonNullable<VatRule['vat_rounding']>;

/** One distinct set of VAT terms among the covering approved versions (one `groupBy` row). */
export interface VatTerms {
  vat_rate_bps: number;
  prices_include_vat: boolean;
  vat_rounding: string;
}

export type VatReason = 'NO_APPROVED_RATE' | 'RATE_VERSION_AMBIGUOUS' | 'VAT_BASE_INCOMPLETE';

const BPS = 10_000n;
const NONE: VatRule = {
  status: 'NO_APPROVED_RATE',
  vat_rate_bps: null,
  prices_include_vat: null,
  vat_rounding: null,
};

/**
 * D8: the shipment records no service code, so every covering service counts. One set of terms
 * applies; none is NO_APPROVED_RATE; services that disagree are RATE_VERSION_AMBIGUOUS, never a pick.
 */
export function vatRuleOf(groups: readonly VatTerms[]): VatRule {
  if (groups.length === 0) return NONE;
  if (groups.length > 1) return { ...NONE, status: 'RATE_VERSION_AMBIGUOUS' };
  const [t] = groups;
  return {
    status: 'APPLIED',
    vat_rate_bps: t.vat_rate_bps,
    prices_include_vat: t.prices_include_vat,
    vat_rounding: t.vat_rounding as VatRounding,
  };
}

/**
 * D9: the VAT of the line's own non-VAT charges, so a freight error is counted once (BR-AUD-01).
 * Exclusive prices: base x bps / 10000. Inclusive prices: base - base x 10000 / (10000 + bps).
 * Rounded as the version says (FEAT-RATE-05 `divide`). Any unreported non-VAT charge leaves the
 * base unknown: only the VAT check is affected (BR-AUD-02).
 */
export function expectedVat(
  rule: VatRule,
  charges: readonly (bigint | null)[]
): bigint | VatReason {
  if (rule.status !== 'APPLIED') return rule.status;
  const { vat_rate_bps, prices_include_vat, vat_rounding } = rule;
  if (vat_rate_bps === null || prices_include_vat === null || vat_rounding === null)
    return 'NO_APPROVED_RATE';
  if (charges.some((c) => c === null)) return 'VAT_BASE_INCOMPLETE';
  const base = charges.reduce<bigint>((sum, c) => sum + (c as bigint), 0n);
  const bps = BigInt(vat_rate_bps);
  if (prices_include_vat) return base - divide(base * BPS, BPS + bps, vat_rounding);
  return divide(base * bps, BPS, vat_rounding);
}

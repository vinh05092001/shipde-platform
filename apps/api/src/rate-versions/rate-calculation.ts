import type {
  RateCalculation,
  RateSimulationInput as ContractInput,
  RateVersion,
} from '@shipde/contracts';
import type { Zone } from './rate-version-input';

export type { RateCalculation };

/** The terms of a rate version that decide a fee (FEAT-RATE-02 golden interpretation). */
export type RateTerms = Pick<
  RateVersion,
  | 'volumetric_divisor'
  | 'weight_rounding_step_g'
  | 'vat_rate_bps'
  | 'prices_include_vat'
  | 'vat_rounding'
  | 'zones'
>;

export type RateSimulationInput = ContractInput & { zone: Zone };

/** D3: why no amount can be stated. Each one is data-incomplete, never a guessed fee. */
export type IncompleteReason = NonNullable<RateCalculation['incomplete_reason']>;

const BPS = 10_000n;
const SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** n / d for n >= 0, d > 0 in exact integers, rounded the way the version says (D2). */
export function divide(n: bigint, d: bigint, mode: RateTerms['vat_rounding']): bigint {
  if (mode === 'DOWN') return n / d;
  if (mode === 'UP') return (n + d - 1n) / d;
  return (2n * n + d) / (2n * d);
}

const ceil = (n: bigint, d: bigint) => (n + d - 1n) / d;

/**
 * FEAT-RATE-05 D2: the FEAT-RATE-02 golden interpretation in exact integer arithmetic.
 * volumetric g = ceil(L x W x H x 1000 / divisor); chargeable = max(actual, volumetric);
 * rounded = max(step, ceil(chargeable / step) x step); fee = first bracket whose inclusive
 * up_to_g holds the rounded weight, else the last fee plus each started extra step, else
 * data-incomplete. VAT on top: VAT = round(fee x bps / 10000); VAT included: pre-tax =
 * round(fee x 10000 / (10000 + bps)), VAT = fee - pre-tax. Pure: the same terms and input
 * always give the same answer, so a stored calculation can be reproduced exactly.
 */
export function calculateRate(terms: RateTerms, input: RateSimulationInput): RateCalculation {
  const actual = BigInt(input.actual_weight_g);
  const dims = input.dimensions_cm;
  const volumetric =
    dims && terms.volumetric_divisor !== null
      ? ceil(
          BigInt(dims.length) * BigInt(dims.width) * BigInt(dims.height) * 1000n,
          BigInt(terms.volumetric_divisor)
        )
      : null;
  const chargeable = volumetric !== null && volumetric > actual ? volumetric : actual;
  const step = BigInt(terms.weight_rounding_step_g);
  const steps = ceil(chargeable, step);
  const rounded = (steps > 1n ? steps : 1n) * step;
  const weights = {
    volumetric_g: volumetric === null ? null : Number(volumetric),
    chargeable_g: Number(chargeable),
    rounded_g: Number(rounded),
  };
  const incomplete = (
    reason: IncompleteReason,
    bracket: RateCalculation['bracket'] = null,
    extra_steps: RateCalculation['extra_steps'] = null
  ): RateCalculation => ({
    outcome: 'DATA_INCOMPLETE',
    incomplete_reason: reason,
    ...weights,
    bracket,
    extra_steps,
    fee_vnd: null,
    pre_tax_vnd: null,
    vat_vnd: null,
    total_vnd: null,
  });

  const rules = terms.zones.find((z) => z.zone === input.zone);
  if (!rules || rules.brackets.length === 0) return incomplete('ZONE_NOT_PRICED');
  const found = rules.brackets.find((b) => rounded <= BigInt(b.up_to_g));
  const last = rules.brackets[rules.brackets.length - 1];
  const bracket = { ...(found ?? last) };
  let fee = BigInt(bracket.fee_vnd);
  let extra_steps: RateCalculation['extra_steps'] = null;
  if (!found) {
    const extra = rules.extra_step;
    if (!extra) return incomplete('ABOVE_LAST_BRACKET', bracket);
    const count = ceil(rounded - BigInt(last.up_to_g), BigInt(extra.step_g));
    extra_steps = { step_g: extra.step_g, fee_vnd: extra.fee_vnd, count: Number(count) };
    fee += count * BigInt(extra.fee_vnd);
  }

  const bps = BigInt(terms.vat_rate_bps);
  let preTax = fee;
  let vat: bigint;
  if (terms.prices_include_vat) {
    preTax = divide(fee * BPS, BPS + bps, terms.vat_rounding);
    vat = fee - preTax;
  } else vat = divide(fee * bps, BPS, terms.vat_rounding);
  const total = preTax + vat;
  // D4: an amount JSON cannot carry exactly is never rounded into a plausible number.
  if (total > SAFE) return incomplete('AMOUNT_OUT_OF_RANGE', bracket, extra_steps);
  return {
    outcome: 'CALCULATED',
    incomplete_reason: null,
    ...weights,
    bracket,
    extra_steps,
    fee_vnd: Number(fee),
    pre_tax_vnd: Number(preTax),
    vat_vnd: Number(vat),
    total_vnd: Number(total),
  };
}

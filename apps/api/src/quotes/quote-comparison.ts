import { quoteState } from '../quote-normalization/quote-normalizer';
import type { QuotedOption, SlaDays } from './carrier-quote-client';
import type { AccountQuoteResult } from './quote-fanout';

/** FEAT-SEL-01 badges; one option may hold several. */
export type ComparisonBadge = 'CHEAPEST' | 'FASTEST' | 'BALANCED';

/** D4: fixed equal weights (sum 100) until shop-configurable weights land with FEAT-SEL-02. */
export const BALANCED_WEIGHTS = { price: 50, speed: 50 } as const;

/** Non-negative price and speed weights; FEAT-SEL-03 D10 passes a shop's SEL-02 cost and speed. */
export type BalancedWeights = { price: number; speed: number };

/** Legacy D5 history envelope shared with routing. */
export const HISTORY_UNAVAILABLE = {
  available: false,
  reason_code: 'PERFORMANCE_SOURCE_UNAVAILABLE',
} as const;

export interface ComparedOption {
  carrier_account_id: string;
  carrier_code: AccountQuoteResult['carrier_code'];
  service_code: string;
  total_fee_vnd: number;
  sla_days: SlaDays | null;
  expires_at: string | null;
  /** 0..100; null when the option states no SLA, so it cannot be weighed on speed (D3). */
  balanced_score: number | null;
  badges: ComparisonBadge[];
  /** Legacy field retained for comparison and routing consumers. */
  historical_performance: null;
}

export interface QuoteComparison {
  options: ComparedOption[];
  history: typeof HISTORY_UNAVAILABLE;
}

type Candidate = ComparedOption & {
  order: number;
  account: AccountQuoteResult;
  quote: QuotedOption;
};
type Timed = Candidate & { sla_days: SlaDays };

const FRACTION = /(:\d{2})\.(\d+)/;
const LEAP = /:60(?=[Zz+-])/;

/**
 * Epoch ms of the whole second of an RFC 3339 expiry the fan-out accepted (fraction dropped). A
 * leap second (`:60`) ends one second after `:59`; anything unparseable is NaN.
 */
export function expiryMs(value: string): number {
  const whole = value.replace(FRACTION, '$1');
  if (!LEAP.test(whole)) return Date.parse(whole);
  return Date.parse(whole.replace(LEAP, ':59')) + 1000;
}

/**
 * D2: true when `value` is strictly later than the integer epoch ms `nowMs`, judged on every
 * fractional-second digit the fan-out accepted (Date.parse would truncate to the millisecond, so
 * 00:00:00.0009Z would tie 00:00:00.000Z and be dropped). Unparseable is false (fail closed).
 */
export function expiresAfter(value: string, nowMs: number): boolean {
  const second = expiryMs(value);
  if (Number.isNaN(second)) return false;
  const digits = (FRACTION.exec(value)?.[2] ?? '').padEnd(3, '0');
  const ms = second + Number(digits.slice(0, 3));
  return ms > nowMs || (ms === nowMs && /[1-9]/.test(digits.slice(3)));
}

/** Linear 0..1 where the lowest value scores 1; one distinct value scores 1 for everyone. */
function scale(value: number, low: number, high: number): number {
  return high === low ? 1 : (high - value) / (high - low);
}

/** The first candidate under `before` (a strict "a ranks ahead of b"); undefined when empty. */
function best<T extends Candidate>(list: T[], before: (a: T, b: T) => number): T | undefined {
  return list.reduce<T | undefined>((top, c) => (!top || before(c, top) < 0 ? c : top), undefined);
}

const noSlaLast = (o: Candidate) => o.sla_days?.max_days ?? Number.POSITIVE_INFINITY;

/**
 * FEAT-SEL-01 A1: flattens every AVAILABLE option that has not expired at `nowMs` and marks the
 * cheapest (lowest total payable fee, BR-SEL-01), the fastest (lowest guaranteed `max_days`, then
 * `min_days`) and the balanced option (highest score over price and speed). Ties, per badge:
 * CHEAPEST by lower `max_days` (no SLA last) then input order; FASTEST by lower fee then input
 * order; BALANCED by lower fee, then lower `max_days`, then input order (account creation, then
 * carrier answer order), so the answer is deterministic. Options without an SLA can be cheapest
 * but never fastest or balanced.
 */
export function compareQuotes(
  results: AccountQuoteResult[],
  nowMs: number,
  weights: BalancedWeights = BALANCED_WEIGHTS
): QuoteComparison {
  return rankQuotes(results, nowMs, weights, (option) => option);
}

export function rankQuotes<T>(
  results: AccountQuoteResult[],
  nowMs: number,
  weights: BalancedWeights,
  project: (option: ComparedOption, account: AccountQuoteResult, quote: QuotedOption) => T
) {
  const candidates: Candidate[] = [];
  for (const r of results) {
    if (r.availability !== 'AVAILABLE') continue;
    for (const o of r.options) {
      // D2 / FEAT-QTE-02: an expired price cannot be booked, so it is never compared (NaN fails closed).
      if (o.normalized) {
        if (quoteState(o.normalized, nowMs) === 'EXPIRED') continue;
      } else if (o.expires_at !== null && !expiresAfter(o.expires_at, nowMs)) {
        continue;
      }
      candidates.push({
        carrier_account_id: r.carrier_account_id,
        carrier_code: r.carrier_code,
        service_code: o.service_code,
        total_fee_vnd: o.total_fee_vnd,
        sla_days: o.sla_days && { min_days: o.sla_days.min_days, max_days: o.sla_days.max_days },
        expires_at: o.expires_at,
        balanced_score: null,
        badges: [],
        historical_performance: null,
        order: candidates.length,
        account: r,
        quote: o,
      });
    }
  }
  const timed = candidates.filter((c): c is Timed => c.sla_days !== null);
  if (timed.length) {
    // A loop, not Math.min(...spread): an adapter may answer any number of options.
    let [fLow, fHigh, dLow, dHigh] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const c of timed) {
      [fLow, fHigh] = [Math.min(fLow, c.total_fee_vnd), Math.max(fHigh, c.total_fee_vnd)];
      [dLow, dHigh] = [Math.min(dLow, c.sla_days.max_days), Math.max(dHigh, c.sla_days.max_days)];
    }
    // FEAT-SEL-03 D10: weights are renormalised to 100 (exactly SEL-01's score at 50/50); with
    // both at 0 the fixed equal weights apply.
    const w = weights.price + weights.speed > 0 ? weights : BALANCED_WEIGHTS;
    const k = 100 / (w.price + w.speed);
    for (const c of timed) {
      c.balanced_score = Math.round(
        (w.price * scale(c.total_fee_vnd, fLow, fHigh) +
          w.speed * scale(c.sla_days.max_days, dLow, dHigh)) *
          k
      );
    }
  }
  const cheapest = best(
    candidates,
    (a, b) => a.total_fee_vnd - b.total_fee_vnd || noSlaLast(a) - noSlaLast(b) || a.order - b.order
  );
  const fastest = best(
    timed,
    (a, b) =>
      a.sla_days.max_days - b.sla_days.max_days ||
      a.sla_days.min_days - b.sla_days.min_days ||
      a.total_fee_vnd - b.total_fee_vnd ||
      a.order - b.order
  );
  const balanced = best(
    timed,
    (a, b) =>
      (b.balanced_score ?? 0) - (a.balanced_score ?? 0) ||
      a.total_fee_vnd - b.total_fee_vnd ||
      a.sla_days.max_days - b.sla_days.max_days ||
      a.order - b.order
  );
  cheapest?.badges.push('CHEAPEST');
  fastest?.badges.push('FASTEST');
  balanced?.badges.push('BALANCED');
  return {
    options: candidates.map(({ order: _order, account, quote, ...option }) =>
      project(option, account, quote)
    ),
    history: HISTORY_UNAVAILABLE,
  };
}

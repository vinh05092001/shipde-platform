import { record } from '../ghn/ghn-client';
import { MAX_SLA_DAYS } from '../quote-normalization/quote-normalizer';
import {
  type CarrierQuoteFeeLine,
  InvalidCarrierQuoteResponseError,
  type SlaDays,
} from './carrier-quote-client';
import { MAX_QUOTE_FEE_VND, MAX_QUOTE_OPTIONS } from './quote-options';

export function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function readServices(raw: unknown) {
  if (!Array.isArray(raw) || raw.length > MAX_QUOTE_OPTIONS) {
    throw new InvalidCarrierQuoteResponseError();
  }
  const seen = new Set<number>();
  return raw.map((value) => {
    const { service_id, service_type_id } = record(value);
    if (!positiveInteger(service_id) || !positiveInteger(service_type_id) || seen.has(service_id)) {
      throw new InvalidCarrierQuoteResponseError();
    }
    seen.add(service_id);
    // The catalog's standard/express examples are buckets, not pinned GHN service IDs.
    return { code: `GHN_${service_id}`, type: service_type_id };
  });
}

const feeFields = {
  SURCHARGE: [
    'pick_station_fee',
    'r2s_fee',
    'document_return',
    'double_check',
    'change_to_address_fee',
    'change_return_address_fee',
  ],
  REMOTE_AREA_SURCHARGE: ['pick_remote_areas_fee', 'deliver_remote_areas_fee'],
  COD_FEE: ['cod_fee', 'cod_failed_fee'],
  INSURANCE_FEE: ['insurance_fee'],
  RETURN_FEE: ['return_again', 'return'],
};

function vnd(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_QUOTE_FEE_VND
  ) {
    throw new InvalidCarrierQuoteResponseError();
  }
  return value;
}

export function readFee(raw: unknown) {
  const data = record(raw);
  const total_fee_vnd = vnd(data.total);
  const fees: CarrierQuoteFeeLine[] = [{ code: 'BASE_FREIGHT', amount_vnd: vnd(data.service_fee) }];
  for (const [code, fields] of Object.entries(feeFields)) {
    const supplied = fields.filter((key) => Object.hasOwn(data, key));
    if (supplied.length) {
      fees.push({ code, amount_vnd: supplied.reduce((sum, key) => sum + vnd(data[key]), 0) });
    }
  }
  // No coupon was requested. The catalog cannot express a negative discount line. Do not
  // disguise a discount, unknown fee, or VAT as freight to force the numbers to reconcile.
  if (
    (Object.hasOwn(data, 'coupon_value') && vnd(data.coupon_value) !== 0) ||
    fees.reduce((sum, fee) => sum + fee.amount_vnd, 0) !== total_fee_vnd
  ) {
    throw new InvalidCarrierQuoteResponseError();
  }
  return { total_fee_vnd, fees };
}

export function readLeadtime(raw: unknown) {
  const { leadtime } = record(raw);
  // Normalize the provider's absolute estimate, not a guaranteed min/max SLA.
  if (!positiveInteger(leadtime) || leadtime > 253_402_300_799) return null;
  return new Date(leadtime * 1000).toISOString();
}

const DAY_MS = 86_400_000;
// Asia/Ho_Chi_Minh has no DST and is UTC+07:00 for modern shipping dates.
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const vnDay = (ms: number) => Math.floor((ms + VN_OFFSET_MS) / DAY_MS);

/** Rank on the quoted EDD's local day, not hours in transit or a carrier guarantee. */
export function slaFromLeadtime(estimate: string | null, nowMs: number): SlaDays | null {
  if (estimate === null || !Number.isFinite(nowMs)) return null;
  const etaMs = Date.parse(estimate);
  if (!Number.isFinite(etaMs)) return null;
  const days = Math.max(0, Math.min(MAX_SLA_DAYS, vnDay(etaMs) - vnDay(nowMs)));
  return { min_days: days, max_days: days };
}

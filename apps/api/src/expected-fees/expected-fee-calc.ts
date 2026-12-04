import { CanonicalApiException } from '../auth/auth.service';
import { foldText, readUnit } from '../addresses/address-text';
import { normalizeAddress } from '../addresses/normalize';

/**
 * FEAT-AUD-01 A1: the expected base freight of one shipment from the shop's rate card. Pure
 * functions only (no I/O, no clock), so the same rows always give the same result.
 */

export type RouteType = 'INTRA_PROVINCE' | 'INTER_PROVINCE';
export type WeightBasis = 'CARRIER_CHARGED' | 'SHOP_DECLARED' | 'VOLUMETRIC';
export type FeeStatus = 'CALCULATED' | 'DATA_INCOMPLETE' | 'NO_RATE' | 'RATE_AMBIGUOUS';
export type FeeReason =
  | 'WEIGHT_MISSING'
  | 'DIMENSIONS_INVALID'
  | 'ROUTE_UNRESOLVED'
  | 'NO_RATE_CARD'
  | 'RATE_CARD_OVERLAP'
  | 'RATE_CARD_INVALID'
  | 'NO_TIER'
  | 'TIER_OVERLAP'
  | 'TIER_INVALID'
  | 'TOO_MANY_TIERS';

/** Canonical fee components (FEAT-CAR-01 catalog) a foundation rate card holds no rule for (D4). */
export const UNCOVERED_COMPONENTS = [
  'SURCHARGE',
  'REMOTE_AREA_SURCHARGE',
  'COD_FEE',
  'INSURANCE_FEE',
  'RETURN_FEE',
  'OTHER_FEE',
  'VAT',
] as const;

/** Upper bound on tiers read for one route; more than this is refused, never silently cut. */
export const MAX_TIERS = 200;
/** Largest accepted parcel side: L x W x H x 1000 / divisor stays below MAX_SAFE_INTEGER. */
const MAX_SIDE_CM = 10_000;
const MAX_GRAMS = 2_147_483_647;
const VN_OFFSET_MS = 7 * 3600 * 1000;

export interface TierRow {
  weight_from_g: number;
  weight_to_g: number;
  base_fee: bigint;
  step_fee: bigint;
  step_weight_g: number;
}

export interface WeightInput {
  charged_weight_g: number | null;
  declared_weight_g: number;
  dimensions: unknown;
}

export interface WeightResult {
  basis: WeightBasis | null;
  chargeable_g: number | null;
  carrier_charged_g: number | null;
  declared_g: number | null;
  volumetric_g: number | null;
  dimensions_invalid: boolean;
  /** Usable dimensions but no usable divisor: the volumetric weight, so the weight, is unknown. */
  volumetric_unknown: boolean;
  /** The card's divisor is needed (usable dimensions, no carrier weight) but is not positive. */
  divisor_invalid: boolean;
}

/** The shipment's calendar date in Vietnam (UTC+7, no daylight saving), as YYYY-MM-DD (D3). */
export function vietnamDate(at: Date): string {
  return new Date(at.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
}

const positiveInt = (v: unknown, max: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v <= max;

const validDivisor = (d: number | null): d is number =>
  typeof d === 'number' && Number.isSafeInteger(d) && d > 0;

/** L x W x H in cm3; null without dimensions; INVALID unless three integer sides 1..10,000 (D5). */
function parcelVolume(dimensions: unknown): bigint | null | 'INVALID' {
  if (dimensions === null || dimensions === undefined) return null;
  if (typeof dimensions !== 'object' || Array.isArray(dimensions)) return 'INVALID';
  const d = dimensions as Record<string, unknown>;
  const sides = ['length', 'width', 'height'].map((k) => (Object.hasOwn(d, k) ? d[k] : undefined));
  if (!sides.every((s) => positiveInt(s, MAX_SIDE_CM))) return 'INVALID';
  return sides.reduce<bigint>((v, s) => v * BigInt(s as number), 1n);
}

/**
 * ceil(L x W x H cm x 1000 / divisor) grams (D5), exact in BigInt and at most 10^15 (a safe
 * integer). It is never capped: a weight above every tier is NO_TIER, not a lighter fallback.
 */
export function volumetricGrams(dimensions: unknown, divisor: number): number | null | 'INVALID' {
  const volume = parcelVolume(dimensions);
  if (typeof volume !== 'bigint' || !validDivisor(divisor))
    return volume === 'INVALID' ? volume : null;
  return Number((volume * 1000n + BigInt(divisor) - 1n) / BigInt(divisor));
}

/**
 * BR-AUD-04: the carrier's charged weight when it reported one; otherwise the larger of the shop's
 * declared weight and the volumetric weight. Zero or missing weights never count. With usable
 * dimensions but no usable divisor the weight is unknown, never the declared weight alone.
 */
export function chargeableWeight(input: WeightInput, divisor: number | null): WeightResult {
  const carrier = positiveInt(input.charged_weight_g, MAX_GRAMS) ? input.charged_weight_g : null;
  const declared = positiveInt(input.declared_weight_g, MAX_GRAMS) ? input.declared_weight_g : null;
  const volume = parcelVolume(input.dimensions);
  const usable = typeof volume === 'bigint';
  const vol =
    usable && validDivisor(divisor) ? (volumetricGrams(input.dimensions, divisor) as number) : null;
  const base = { carrier_charged_g: carrier, declared_g: declared, volumetric_g: vol };
  const flags = {
    dimensions_invalid: volume === 'INVALID',
    volumetric_unknown: carrier === null && usable && vol === null,
    divisor_invalid: carrier === null && usable && divisor !== null && !validDivisor(divisor),
  };
  if (carrier !== null)
    return { ...base, ...flags, basis: 'CARRIER_CHARGED', chargeable_g: carrier };
  if (flags.volumetric_unknown) return { ...base, ...flags, basis: null, chargeable_g: null };
  if (vol !== null && (declared === null || vol > declared))
    return { ...base, ...flags, basis: 'VOLUMETRIC', chargeable_g: vol };
  if (declared !== null)
    return { ...base, ...flags, basis: 'SHOP_DECLARED', chargeable_g: declared };
  return { ...base, ...flags, basis: null, chargeable_g: null };
}

/** A comparable province key: the reference code when known, else the folded bare name (D6). */
export function provinceKey(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string' || !foldText(raw)) return null;
  const matched = normalizeAddress({ province: raw });
  if (matched.status === 'MATCHED') return `code:${matched.candidates[0].province.code}`;
  const typed = readUnit(raw).find((r) => r.type === 'Tỉnh' || r.type === 'Thành phố');
  const name = typed ? [...typed.keys][0] : foldText(raw);
  return `name:${name.replace(/ /g, '')}`;
}

export function routeType(origin: string | null, destination: string | null): RouteType | null {
  const a = provinceKey(origin);
  const b = provinceKey(destination);
  if (a === null || b === null) return null;
  return a === b ? 'INTRA_PROVINCE' : 'INTER_PROVINCE';
}

function tierValid(t: TierRow): boolean {
  return (
    Number.isSafeInteger(t.weight_from_g) &&
    Number.isSafeInteger(t.weight_to_g) &&
    Number.isSafeInteger(t.step_weight_g) &&
    t.weight_from_g >= 0 &&
    t.weight_to_g > t.weight_from_g &&
    t.base_fee >= 0n &&
    t.step_fee >= 0n &&
    t.step_weight_g >= 0 &&
    (t.step_fee === 0n || t.step_weight_g > 0)
  );
}

/** Money leaves BigInt only inside 0..MAX_SAFE_INTEGER; anything else fails closed. */
export function vnd(amount: bigint): number {
  if (amount < 0n || amount > BigInt(Number.MAX_SAFE_INTEGER))
    throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Không tính được cước dự kiến', false);
  return Number(amount);
}

type TierFault = { ok: false; status: FeeStatus; reason: FeeReason };

/**
 * D7: faults of the route's tier table as a whole. They need no weight, so they are reported even
 * when an earlier input (weight, divisor) already failed (D8: every reason found is listed).
 */
export function tierTableFaults(tiers: readonly TierRow[]): TierFault[] {
  const faults: TierFault[] = [];
  if (tiers.length > MAX_TIERS)
    faults.push({ ok: false, status: 'RATE_AMBIGUOUS', reason: 'TOO_MANY_TIERS' });
  // Every loaded tier is checked even when there are too many: both faults are reported (D8).
  if (!tiers.every(tierValid))
    faults.push({ ok: false, status: 'RATE_AMBIGUOUS', reason: 'TIER_INVALID' });
  return faults;
}

/** The first fault of the route's tier table, or null when the table is usable. */
export function tierTableFault(tiers: readonly TierRow[]): TierFault | null {
  return tierTableFaults(tiers)[0] ?? null;
}

export type TierPick =
  | { ok: true; tier: TierRow; base_fee: number; step_fee: number; steps: number; amount: number }
  | TierFault;

/**
 * D7: a tier covers weights above `weight_from_g` up to and including `weight_to_g`. Its fee is
 * `base_fee` plus `step_fee` for every started `step_weight_g` above `weight_from_g`. No tier, more
 * than one tier or an invalid tier is never guessed around. Any invalid tier of the route makes the
 * route's table ambiguous: an empty or reversed band covers no weight, so it is checked first.
 */
export function pickTier(tiers: readonly TierRow[], grams: number): TierPick {
  const table = tierTableFault(tiers);
  if (table) return table;
  const hits = tiers.filter((t) => t.weight_from_g < grams && grams <= t.weight_to_g);
  if (hits.length === 0) return { ok: false, status: 'NO_RATE', reason: 'NO_TIER' };
  if (hits.length > 1) return { ok: false, status: 'RATE_AMBIGUOUS', reason: 'TIER_OVERLAP' };
  const [tier] = hits;
  const above = grams - tier.weight_from_g;
  const steps = tier.step_fee > 0n ? Math.ceil(above / tier.step_weight_g) : 0;
  const amount = vnd(tier.base_fee + BigInt(steps) * tier.step_fee);
  return {
    ok: true,
    tier,
    base_fee: vnd(tier.base_fee),
    step_fee: vnd(tier.step_fee),
    steps,
    amount,
  };
}

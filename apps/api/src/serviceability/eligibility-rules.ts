import type { CarrierCode } from '@shipde/contracts';

/**
 * Eligibility rule data for FEAT-AVL-01 Slice A1 (decisions D3 and D4 in the Work Item). The values
 * are an UNVERIFIED seed: the capability registry (FEAT-CAR-06) and carrier address mapping
 * (FEAT-ADR-02) replace them per account and environment. Every result names the version it used.
 */
export const RULES_VERSION = 'AVL-A1-RULES-1';

/** Closed list of goods categories a shop user declares for a parcel. */
export const GOODS_CATEGORIES = [
  'GENERAL',
  'DOCUMENT',
  'FOOD',
  'COSMETICS',
  'FRAGILE',
  'LIQUID',
  'BATTERY',
  'FLAMMABLE',
] as const;
export type GoodsCategory = (typeof GOODS_CATEGORIES)[number];

/** Administrative level a carrier needs on both ends before it can answer. */
export type AddressLevel = 'PROVINCE' | 'DISTRICT' | 'WARD';

export interface CarrierRule {
  address_level: AddressLevel;
  max_weight_g: number;
  /** Longest side; checked only when the caller sends dimensions. */
  max_side_cm: number;
  max_cod_vnd: number;
  /** Canonical province codes the carrier does not serve, as origin or destination. */
  unserved_provinces: readonly string[];
  /** Goods refused on every service of the carrier. */
  prohibited_goods: readonly GoodsCategory[];
  /** Goods refused on one service type, e.g. air-linked FAST services. */
  service_type_goods: Readonly<Record<string, readonly GoodsCategory[]>>;
}

export type EligibilityRules = Readonly<Record<CarrierCode, CarrierRule>>;

/** Injection token, so tests and the registry slice can supply other rule data. */
export const ELIGIBILITY_RULES = Symbol('ELIGIBILITY_RULES');

const AIR_RESTRICTED: readonly GoodsCategory[] = ['BATTERY', 'LIQUID'];

const rule = (
  address_level: AddressLevel,
  max_weight_g: number,
  max_side_cm: number,
  max_cod_vnd: number
): CarrierRule => ({
  address_level,
  max_weight_g,
  max_side_cm,
  max_cod_vnd,
  unserved_provinces: [],
  prohibited_goods: ['FLAMMABLE'],
  service_type_goods: { FAST: AIR_RESTRICTED },
});

export const SEED_ELIGIBILITY_RULES: EligibilityRules = {
  GHN: rule('WARD', 50_000, 200, 50_000_000),
  GHTK: rule('DISTRICT', 20_000, 150, 20_000_000),
  VIETTEL_POST: rule('DISTRICT', 30_000, 150, 30_000_000),
  JT: rule('DISTRICT', 30_000, 150, 30_000_000),
};

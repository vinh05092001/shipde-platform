import type { ShipmentExpectedFee } from '@shipde/contracts';
import {
  chargeableWeight,
  pickTier,
  tierTableFaults,
  UNCOVERED_COMPONENTS,
  type FeeReason,
  type FeeStatus,
  type RouteType,
  type TierRow,
  type WeightInput,
} from './expected-fee-calc';

export interface FeeShipmentRow extends WeightInput {
  id: string;
  carrier_code: ShipmentExpectedFee['carrier_code'];
  tracking_code: string;
}

export interface RateCardRow {
  id: string;
  version: number;
  effective_from: Date;
  effective_to: Date | null;
  volumetric_divisor: number;
}

export interface FeeInputs {
  shipment: FeeShipmentRow;
  /** Rate cards effective on the shipment date (at most two are read: two means overlap). */
  cards: readonly RateCardRow[];
  route: RouteType | null;
  /** Tiers of the single card for the route, read only when card and route are known. */
  tiers: readonly TierRow[];
}

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

/** The A1 card result: its reasons stay the A1 set, which FEAT-AUD-03 copies into its own report. */
export type CardFeeView = Omit<ShipmentExpectedFee, 'reasons'> & { reasons: FeeReason[] };

/**
 * FEAT-AUD-01 A1 result. The first missing input decides the status; every reason found is listed,
 * so a shop can fix all of them at once. Only CALCULATED carries an amount (BR-AUD-02, D8).
 */
export function expectedFeeView({ shipment, cards, route, tiers }: FeeInputs): CardFeeView {
  const card = cards.length === 1 ? cards[0] : null;
  const weight = chargeableWeight(shipment, card ? card.volumetric_divisor : null);
  const reasons: FeeReason[] = [];
  let status: FeeStatus | null = null;
  const fail = (s: FeeStatus, r: FeeReason) => {
    status ??= s;
    reasons.push(r);
  };
  if (cards.length === 0) fail('NO_RATE', 'NO_RATE_CARD');
  if (cards.length > 1) fail('RATE_AMBIGUOUS', 'RATE_CARD_OVERLAP');
  if (weight.divisor_invalid) fail('RATE_AMBIGUOUS', 'RATE_CARD_INVALID');
  if (weight.dimensions_invalid) reasons.push('DIMENSIONS_INVALID');
  // Missing whenever no input could give a weight, with or without a card (D8).
  if (weight.chargeable_g === null && !weight.volumetric_unknown)
    fail('DATA_INCOMPLETE', 'WEIGHT_MISSING');
  if (route === null) fail('DATA_INCOMPLETE', 'ROUTE_UNRESOLVED');
  // The route's tier table is judged without a weight, so no earlier failure hides it (D7, D8).
  // Tiers are read only for a single card and a known route; otherwise the list is empty.
  for (const fault of tierTableFaults(tiers)) fail(fault.status, fault.reason);
  let base_freight: ShipmentExpectedFee['components'][number] | null = null;
  if (status === null && weight.chargeable_g !== null) {
    const pick = pickTier(tiers, weight.chargeable_g);
    if (pick.ok)
      base_freight = {
        code: 'BASE_FREIGHT',
        amount: pick.amount,
        tier: {
          weight_from_g: pick.tier.weight_from_g,
          weight_to_g: pick.tier.weight_to_g,
          base_fee: pick.base_fee,
          step_fee: pick.step_fee,
          step_weight_g: pick.tier.step_weight_g,
          steps: pick.steps,
        },
      };
    else fail(pick.status, pick.reason);
  }
  const components = base_freight ? [base_freight] : [];
  return {
    shipment_id: shipment.id,
    carrier_code: shipment.carrier_code,
    tracking_code: shipment.tracking_code,
    status: status ?? 'CALCULATED',
    reasons,
    authoritative: false,
    rate_card: card
      ? {
          id: card.id,
          version: card.version,
          effective_from: day(card.effective_from) as string,
          effective_to: day(card.effective_to),
          volumetric_divisor: card.volumetric_divisor,
        }
      : null,
    route_type: route,
    weight: {
      basis: weight.basis,
      chargeable_g: weight.chargeable_g,
      carrier_charged_g: weight.carrier_charged_g,
      declared_g: weight.declared_g,
      volumetric_g: weight.volumetric_g,
    },
    components,
    uncovered_components: [...UNCOVERED_COMPONENTS],
    expected_total: base_freight ? base_freight.amount : null,
  };
}

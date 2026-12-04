import type { RateVersion, ShipmentExpectedFee } from '@shipde/contracts';
import { calculateRate, type RateCalculation } from '../rate-versions/rate-calculation';
import type { Zone } from '../rate-versions/rate-version-input';
import type { ApprovedRead } from './expected-fee-approved';
import { chargeableWeight, type FeeReason, type FeeStatus } from './expected-fee-calc';
import { expectedFeeView, type FeeInputs } from './expected-fee-view';

type Reason =
  | FeeReason
  | 'ZONE_UNRESOLVED'
  | 'ZONE_NOT_PRICED'
  | 'ABOVE_LAST_BRACKET'
  | 'AMOUNT_OUT_OF_RANGE';
type Component = ShipmentExpectedFee['components'][number];

/** D14: an approved version prices base freight and VAT; these stay for Slice A3. */
export const APPROVED_UNCOVERED = [
  'SURCHARGE',
  'REMOTE_AREA_SURCHARGE',
  'COD_FEE',
  'INSURANCE_FEE',
  'RETURN_FEE',
  'OTHER_FEE',
] as const;

/** FEAT-RATE-05 data-incomplete reasons as expected-fee statuses (D13). */
const CALC_STATUS: Record<NonNullable<RateCalculation['incomplete_reason']>, FeeStatus> = {
  ZONE_NOT_PRICED: 'NO_RATE',
  ABOVE_LAST_BRACKET: 'NO_RATE',
  AMOUNT_OUT_OF_RANGE: 'DATA_INCOMPLETE',
};

/**
 * D12: only a same-province route has a zone until the region mapping lands (Slice A3); an
 * inter-province route is unresolved, never guessed as one of the three region zones.
 */
export function zoneOf(route: FeeInputs['route']): Zone | null {
  return route === 'INTRA_PROVINCE' ? 'INTRA_PROVINCE' : null;
}

/**
 * FEAT-AUD-01 A2 result from one approved version alone (D10, D12-D14): the A1 weight rule with the
 * version's divisor, then the FEAT-RATE-05 calculation on that weight (no dimensions, so the
 * volumetric rule is applied once). The first failing input sets the status; every reason is
 * listed. Authoritative only when CALCULATED (BR-RATE-01).
 */
export function approvedFeeView(inputs: FeeInputs, version: RateVersion): ShipmentExpectedFee {
  const { shipment, route } = inputs;
  const divisor = version.volumetric_divisor;
  // A null divisor prices actual weight only: the parcel's dimensions do not count (D13).
  const weight = chargeableWeight(
    divisor === null ? { ...shipment, dimensions: null } : shipment,
    divisor
  );
  const zone = zoneOf(route);
  const reasons: Reason[] = [];
  let status: FeeStatus | null = null;
  const fail = (s: FeeStatus, r: Reason) => {
    status ??= s;
    reasons.push(r);
  };
  if (weight.dimensions_invalid) reasons.push('DIMENSIONS_INVALID');
  if (weight.chargeable_g === null) fail('DATA_INCOMPLETE', 'WEIGHT_MISSING');
  if (route === null) fail('DATA_INCOMPLETE', 'ROUTE_UNRESOLVED');
  else if (zone === null) fail('DATA_INCOMPLETE', 'ZONE_UNRESOLVED');
  let components: Component[] = [];
  let total: number | null = null;
  if (status === null && zone !== null && weight.chargeable_g !== null) {
    const calc = calculateRate(version, {
      zone,
      actual_weight_g: weight.chargeable_g,
      dimensions_cm: null,
    });
    if (calc.outcome === 'CALCULATED' && calc.bracket && calc.total_vnd !== null) {
      components = [
        {
          code: 'BASE_FREIGHT',
          amount: calc.pre_tax_vnd as number,
          price_vnd: calc.fee_vnd as number,
          rounded_g: calc.rounded_g,
          bracket: calc.bracket,
          extra_steps: calc.extra_steps,
        },
        {
          code: 'VAT',
          amount: calc.vat_vnd as number,
          vat_rate_bps: version.vat_rate_bps,
          prices_include_vat: version.prices_include_vat,
          vat_rounding: version.vat_rounding,
        },
      ];
      total = calc.total_vnd;
    } else if (calc.incomplete_reason)
      fail(CALC_STATUS[calc.incomplete_reason], calc.incomplete_reason);
  }
  return {
    shipment_id: shipment.id,
    carrier_code: shipment.carrier_code,
    tracking_code: shipment.tracking_code,
    status: status ?? 'CALCULATED',
    reasons,
    authoritative: status === null,
    rate_card: null,
    route_type: route,
    weight: {
      basis: weight.basis,
      chargeable_g: weight.chargeable_g,
      carrier_charged_g: weight.carrier_charged_g,
      declared_g: weight.declared_g,
      volumetric_g: weight.volumetric_g,
    },
    components,
    uncovered_components: [...APPROVED_UNCOVERED],
    expected_total: total,
    rate_version_status: 'APPLIED',
    rate_version: {
      id: version.id,
      version: version.version,
      service_code: version.service_code,
      effective_from: version.effective_from,
      effective_to: version.effective_to,
      zone,
    },
  };
}

/** D10: the approved result when a version applied, else the A1 card result and the reason why. */
export function feeViewWith(inputs: FeeInputs, approved: ApprovedRead): ShipmentExpectedFee {
  if (approved.status === 'APPLIED') return approvedFeeView(inputs, approved.version);
  return { ...expectedFeeView(inputs), rate_version_status: approved.status, rate_version: null };
}

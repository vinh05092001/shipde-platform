import type { FeeDiscrepancyReport } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { vnd } from './expected-fee-calc';
import { expectedFeeView, type FeeInputs } from './expected-fee-view';
import { expectedVat, type VatReason, type VatRule } from './fee-vat-rule';

/**
 * FEAT-AUD-03 A1: each fee component a carrier statement line charged for one shipment, compared
 * with what Ship Dễ expects (BR-AUD-01: component by component, so offsetting errors never cancel).
 * Pure functions only (no I/O, no clock).
 */

/** The statement's six fee columns (FEAT-IMP-04 template v1), one per component (D3). */
export const FEE_COMPONENTS = {
  FREIGHT: 'fee_base_vnd',
  SURCHARGE: 'fee_surcharge_vnd',
  COD_FEE: 'fee_cod_vnd',
  INSURANCE: 'fee_insurance_vnd',
  RETURN: 'fee_return_vnd',
  VAT: 'fee_vat_vnd',
} as const;
export type FeeComponent = keyof typeof FEE_COMPONENTS;
export type ComponentOutcome = 'MATCHED' | 'OVERCHARGED' | 'UNDERCHARGED' | 'UNVERIFIABLE';
export type OutcomeReason = 'NOT_REPORTED' | 'EXPECTED_FEE_UNAVAILABLE' | 'NO_RULE' | VatReason;
type ShipmentStatus = FeeDiscrepancyReport['shipment_status'];
type FeeColumn = (typeof FEE_COMPONENTS)[FeeComponent];
type Line = FeeDiscrepancyReport['lines'][number];
type ComponentResult = Line['components'][number];

/** Lines shown for one shipment; more are refused from the page, never silently dropped (D6). */
export const MAX_LINES = 50;

export type StatementFeeLine = Record<FeeColumn, bigint | null> & {
  import_id: string;
  row_number: number;
  batch_ref: string | null;
  reported_on: Date | null;
  charged_weight_g: number | null;
  import: { revision: number };
};

const OUTCOMES: readonly ComponentOutcome[] = [
  'MATCHED',
  'OVERCHARGED',
  'UNDERCHARGED',
  'UNVERIFIABLE',
];

/** A signed difference leaves BigInt only inside the safe range; anything else fails closed. */
function signedVnd(amount: bigint): number {
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  if (amount < -max || amount > max)
    throw new CanonicalApiException(
      500,
      'INTERNAL_ERROR',
      'Không tính được chênh lệch cước',
      false
    );
  return Number(amount);
}

/** The five non-VAT columns: the base the line's VAT is charged on (D9). */
const VAT_BASE = (Object.keys(FEE_COMPONENTS) as FeeComponent[]).filter((c) => c !== 'VAT');

/** D4, D10: what Ship Dễ expects for one component, or why it cannot say. */
function expectedFor(
  component: FeeComponent,
  freight: number | null,
  status: ShipmentStatus,
  vat: VatRule,
  line: StatementFeeLine
): bigint | OutcomeReason {
  if (component === 'FREIGHT')
    return freight === null ? 'EXPECTED_FEE_UNAVAILABLE' : BigInt(freight);
  if (component === 'VAT')
    return expectedVat(
      vat,
      VAT_BASE.map((c) => line[FEE_COMPONENTS[c]])
    );
  // A delivered parcel was not sent back: no return fee is due.
  if (component === 'RETURN' && status === 'DELIVERED') return 0n;
  return 'NO_RULE';
}

/** D5: carrier minus expected; only a reported charge against a known expectation is compared. */
function compare(
  component: FeeComponent,
  charged: bigint | null,
  expected: bigint | OutcomeReason
): ComponentResult {
  const known = typeof expected === 'bigint';
  const base = {
    component,
    charged_vnd: charged === null ? null : vnd(charged),
    expected_vnd: known ? vnd(expected) : null,
  };
  if (charged === null || !known) {
    const reason = charged === null ? 'NOT_REPORTED' : (expected as OutcomeReason);
    return { ...base, difference_vnd: null, outcome: 'UNVERIFIABLE', reason };
  }
  const diff = charged - expected;
  const outcome = diff === 0n ? 'MATCHED' : diff > 0n ? 'OVERCHARGED' : 'UNDERCHARGED';
  return { ...base, difference_vnd: signedVnd(diff), outcome, reason: null };
}

/**
 * D2: the line's expected base freight is the FEAT-AUD-01 result with the weight the carrier charged
 * on that line (BR-AUD-04); a line without a usable weight falls back to the shipment's own inputs.
 */
function lineView(inputs: FeeInputs, line: StatementFeeLine) {
  const weight = line.charged_weight_g;
  const shipment =
    typeof weight === 'number' && weight > 0
      ? { ...inputs.shipment, charged_weight_g: weight }
      : inputs.shipment;
  return expectedFeeView({ ...inputs, shipment });
}

function lineComparison(
  inputs: FeeInputs,
  status: ShipmentStatus,
  line: StatementFeeLine,
  vat: VatRule
) {
  const view = lineView(inputs, line);
  const components = (Object.keys(FEE_COMPONENTS) as FeeComponent[]).map((c) =>
    compare(c, line[FEE_COMPONENTS[c]], expectedFor(c, view.expected_total, status, vat, line))
  );
  return { view, components };
}

export function feeDiscrepancyReport(
  inputs: FeeInputs,
  status: ShipmentStatus,
  rows: readonly StatementFeeLine[],
  vat: VatRule,
  effectiveRows: readonly StatementFeeLine[] = rows
): FeeDiscrepancyReport {
  const counts = Object.fromEntries(OUTCOMES.map((o) => [o, 0])) as Record<
    ComponentOutcome,
    number
  >;
  let over = 0n;
  let under = 0n;
  for (const line of effectiveRows.slice(0, MAX_LINES)) {
    for (const result of lineComparison(inputs, status, line, vat).components) {
      counts[result.outcome] += 1;
      const d = BigInt(result.difference_vnd ?? 0);
      if (d > 0n) over += d;
      else under -= d;
    }
  }

  const lines = rows.slice(0, MAX_LINES).map((line): Line => {
    const { view, components } = lineComparison(inputs, status, line, vat);
    return {
      import_id: line.import_id,
      import_revision: line.import.revision,
      row_number: line.row_number,
      batch_ref: line.batch_ref,
      reported_on: line.reported_on ? line.reported_on.toISOString().slice(0, 10) : null,
      charged_weight_g: line.charged_weight_g,
      expected_fee: {
        status: view.status,
        reasons: view.reasons,
        weight_basis: view.weight.basis,
        chargeable_g: view.weight.chargeable_g,
      },
      components,
    };
  });
  const { shipment } = inputs;
  return {
    shipment_id: shipment.id,
    carrier_code: shipment.carrier_code,
    tracking_code: shipment.tracking_code,
    shipment_status: status,
    authoritative: false,
    vat_rule: vat,
    lines,
    lines_truncated: rows.length > MAX_LINES,
    counts,
    suspected_overcharge_vnd: vnd(over),
    suspected_undercharge_vnd: vnd(under),
  };
}

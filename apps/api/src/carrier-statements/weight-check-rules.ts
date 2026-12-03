import type { WeightCheck, WeightFinding as WeightFindingView } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';

/** D3: the closed outcome vocabulary, one per statement line. */
export const WEIGHT_OUTCOMES = [
  'WITHIN_DECLARED',
  'WEIGHT_SUSPECTED',
  'NO_SHIPMENT',
  'UNVERIFIABLE',
] as const;
export type WeightOutcome = (typeof WEIGHT_OUTCOMES)[number];
/** The response lists the first suspected-weight findings in row order; every result stays stored. */
export const FINDING_LIST = 100;

export type WeightShipment = { id: string; declared_weight_g: number };
export type WeightResult = {
  shipment_id: string | null;
  outcome: WeightOutcome;
  declared_weight_g: number | null;
  excess_weight_g: number | null;
};

const corrupt = (): never => {
  throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Kết quả kiểm tra cân nặng hỏng', false);
};

/**
 * D2–D4 (BR-AUD-04): compares the weight the carrier charged on one line with the weight the shop
 * declared on the matched shipment. Carrier weight above the declared weight is a suspected weight
 * finding; it carries no money (D5: the fee check prices the line at the carrier weight on its own).
 * A missing carrier weight, or a shipment without a usable declared weight, makes only this check
 * UNVERIFIABLE (BR-AUD-02); nothing is guessed.
 */
export function weightResult(
  carrierWeight: number | null,
  shipment: WeightShipment | undefined
): WeightResult {
  if (!shipment) {
    return {
      shipment_id: null,
      outcome: 'NO_SHIPMENT',
      declared_weight_g: null,
      excess_weight_g: null,
    };
  }
  const declared = Number.isSafeInteger(shipment.declared_weight_g)
    ? shipment.declared_weight_g
    : 0;
  const usable = declared >= 1 ? declared : null;
  if (usable === null || carrierWeight === null || !Number.isSafeInteger(carrierWeight)) {
    return {
      shipment_id: shipment.id,
      outcome: 'UNVERIFIABLE',
      declared_weight_g: usable,
      excess_weight_g: null,
    };
  }
  const excess = carrierWeight - usable;
  return {
    shipment_id: shipment.id,
    outcome: excess > 0 ? 'WEIGHT_SUSPECTED' : 'WITHIN_DECLARED',
    declared_weight_g: usable,
    excess_weight_g: excess,
  };
}

export type StoredWeightFinding = {
  row_number: number;
  waybill: string;
  shipment_id: string | null;
  outcome: string;
  carrier_weight_g: number | null;
  declared_weight_g: number | null;
  excess_weight_g: number | null;
  created_by: string;
  created_at: Date;
};

function findingView(f: StoredWeightFinding): WeightFindingView {
  if (
    f.shipment_id === null ||
    f.carrier_weight_g === null ||
    f.declared_weight_g === null ||
    f.excess_weight_g === null ||
    f.excess_weight_g < 1
  ) {
    return corrupt();
  }
  return {
    row_number: f.row_number,
    waybill: f.waybill,
    shipment_id: f.shipment_id,
    outcome: 'WEIGHT_SUSPECTED',
    carrier_weight_g: f.carrier_weight_g,
    declared_weight_g: f.declared_weight_g,
    excess_weight_g: f.excess_weight_g,
  };
}

/** The stored results of one statement as the response: counts per outcome and the findings. */
export function weightCheckView(
  statement: { id: string; carrier_account_id: string },
  rows: StoredWeightFinding[]
): WeightCheck {
  // A staged import has at least one line (IMP-04 CHECK); no stored row means corrupt input.
  if (!rows.length) return corrupt();
  const counts = Object.fromEntries(WEIGHT_OUTCOMES.map((o) => [o, 0])) as WeightCheck['counts'];
  for (const r of rows) {
    if (!Object.hasOwn(counts, r.outcome)) corrupt();
    counts[r.outcome as WeightOutcome] += 1;
  }
  const findings = rows.filter((r) => r.outcome === 'WEIGHT_SUSPECTED');
  return {
    import_id: statement.id,
    carrier_account_id: statement.carrier_account_id,
    line_count: rows.length,
    counts,
    findings: findings.slice(0, FINDING_LIST).map(findingView),
    findings_truncated: findings.length > FINDING_LIST,
    checked_by: rows[0].created_by,
    checked_at: rows[0].created_at.toISOString(),
  };
}

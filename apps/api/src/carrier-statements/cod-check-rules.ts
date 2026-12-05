import type { CodCheck, CodFinding as CodFindingView, CodResultItem } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';

/** D3: the closed outcome vocabulary, one per statement line. */
export const COD_OUTCOMES = ['MATCHED', 'COD_SHORT', 'COD_OVER', 'NO_SHIPMENT', 'UNVERIFIABLE'];
export type CodOutcome = 'MATCHED' | 'COD_SHORT' | 'COD_OVER' | 'NO_SHIPMENT' | 'UNVERIFIABLE';
/** The response lists the first COD findings in row order; every result stays stored. */
export const FINDING_LIST = 100;

/** D2: statuses with a known expected COD. Delivered collects the shipment COD; these collect none. */
const COLLECTED = 'DELIVERED';
const NO_COLLECTION = new Set(['RETURNED', 'CANCELLED']);

export type ShipmentSnapshot = { id: string; current_status: string; cod_amount: bigint };
export type CodResult = {
  shipment_id: string | null;
  shipment_status: string | null;
  outcome: CodOutcome;
  expected_cod_vnd: bigint | null;
  difference_vnd: bigint | null;
  suspected_amount_vnd: bigint;
};

/**
 * D2–D3: compares the COD the carrier reported on one line with the shipment's expected source COD.
 * A shipment that is not final (or holds an unusable COD) cannot be checked: UNVERIFIABLE, never a
 * guessed amount (BR-AUD-02). The difference is carrier minus expected, exact in BigInt.
 */
export function codResult(carrierCod: bigint, shipment: ShipmentSnapshot | undefined): CodResult {
  if (!shipment) {
    return {
      shipment_id: null,
      shipment_status: null,
      outcome: 'NO_SHIPMENT',
      expected_cod_vnd: null,
      difference_vnd: null,
      suspected_amount_vnd: 0n,
    };
  }
  const status = shipment.current_status;
  // D2: a negative stored COD is unusable whatever the status, so the line is never compared.
  const usable = shipment.cod_amount >= 0n;
  const expected = !usable
    ? null
    : status === COLLECTED
      ? shipment.cod_amount
      : NO_COLLECTION.has(status)
        ? 0n
        : null;
  const base = { shipment_id: shipment.id, shipment_status: status };
  if (expected === null) {
    const none = { expected_cod_vnd: null, difference_vnd: null, suspected_amount_vnd: 0n };
    return { ...base, outcome: 'UNVERIFIABLE', ...none };
  }
  const difference = carrierCod - expected;
  const outcome = difference === 0n ? 'MATCHED' : difference < 0n ? 'COD_SHORT' : 'COD_OVER';
  return {
    ...base,
    outcome,
    expected_cod_vnd: expected,
    difference_vnd: difference,
    suspected_amount_vnd: difference < 0n ? -difference : difference,
  };
}

const MAX = BigInt(Number.MAX_SAFE_INTEGER);

/** D4: money leaves BigInt only inside the safe range; anything else is a non-retryable 500. */
export function vnd(value: bigint, signed = false): number {
  if (value > MAX || value < (signed ? -MAX : 0n)) {
    throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Số tiền vượt giới hạn an toàn', false);
  }
  return Number(value);
}

export type StoredFinding = {
  row_number: number;
  waybill: string;
  shipment_id: string | null;
  shipment_status: string | null;
  outcome: string;
  carrier_cod_vnd: bigint;
  expected_cod_vnd: bigint | null;
  difference_vnd: bigint | null;
  suspected_amount_vnd: bigint;
  created_by: string;
  created_at: Date;
};

type ComparedFinding = StoredFinding & {
  shipment_id: string;
  expected_cod_vnd: bigint;
  difference_vnd: bigint;
};

const SIGN: Record<string, bigint> = { MATCHED: 0n, COD_SHORT: -1n, COD_OVER: 1n };

/**
 * D2, D4: a stored compared row is trusted only when its status is final and its arithmetic holds
 * (the CHECK enforces both; this guards rows written before it). A broken row fails closed: it is
 * counted UNVERIFIABLE and never shown as a COD amount, instead of failing the whole response.
 */
function isCompared(f: StoredFinding): f is ComparedFinding {
  const sign = SIGN[f.outcome];
  if (sign === undefined || f.shipment_id === null || f.shipment_status === null) return false;
  if (f.expected_cod_vnd === null || f.difference_vnd === null) return false;
  // D2: only a final status is compared; RETURNED and CANCELLED expect zero.
  const status = f.shipment_status;
  if (status !== COLLECTED && !(NO_COLLECTION.has(status) && f.expected_cod_vnd === 0n))
    return false;
  const d = f.difference_vnd;
  return (
    f.expected_cod_vnd >= 0n &&
    d === f.carrier_cod_vnd - f.expected_cod_vnd &&
    f.suspected_amount_vnd === (d < 0n ? -d : d) &&
    (d === 0n ? 0n : d < 0n ? -1n : 1n) === sign
  );
}

/** The outcome a stored row is reported under: a compared outcome only when it is consistent. */
export function reportedOutcome(f: StoredFinding): string {
  return Object.hasOwn(SIGN, f.outcome) && !isCompared(f) ? 'UNVERIFIABLE' : f.outcome;
}

function findingView(f: ComparedFinding): CodFindingView {
  return {
    row_number: f.row_number,
    waybill: f.waybill,
    shipment_id: f.shipment_id,
    shipment_status: f.shipment_status as CodFindingView['shipment_status'],
    outcome: f.outcome as CodFindingView['outcome'],
    carrier_cod_vnd: vnd(f.carrier_cod_vnd),
    expected_cod_vnd: vnd(f.expected_cod_vnd),
    difference_vnd: vnd(f.difference_vnd, true),
    suspected_amount_vnd: vnd(f.suspected_amount_vnd),
  };
}

/**
 * D9/D11 (A2): one stored result as a list item, under its reported outcome. Amounts beyond the
 * carrier COD are shown only for a consistent compared row; any other row shows none.
 */
export function resultItem(f: StoredFinding): CodResultItem {
  const outcome = reportedOutcome(f);
  if (!COD_OUTCOMES.includes(outcome)) {
    throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Kết quả kiểm tra COD hỏng', false);
  }
  const compared = isCompared(f);
  return {
    row_number: f.row_number,
    waybill: f.waybill,
    shipment_id: f.shipment_id,
    shipment_status: f.shipment_status,
    outcome: outcome as CodResultItem['outcome'],
    carrier_cod_vnd: vnd(f.carrier_cod_vnd),
    expected_cod_vnd: compared ? vnd(f.expected_cod_vnd) : null,
    difference_vnd: compared ? vnd(f.difference_vnd, true) : null,
    suspected_amount_vnd: compared ? vnd(f.suspected_amount_vnd) : null,
  };
}

/** The stored results of one statement as the response: counts per outcome and the COD findings. */
export function codCheckView(
  statement: { id: string; carrier_account_id: string },
  rows: StoredFinding[]
): CodCheck {
  // A staged import has at least one line (IMP-04 CHECK); no stored row means corrupt input.
  if (!rows.length) {
    throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Kết quả kiểm tra COD hỏng', false);
  }
  const counts = Object.fromEntries(COD_OUTCOMES.map((o) => [o, 0])) as CodCheck['counts'];
  const findings: ComparedFinding[] = [];
  for (const r of rows) {
    const outcome = reportedOutcome(r);
    if (!Object.hasOwn(counts, outcome)) {
      throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Kết quả kiểm tra COD hỏng', false);
    }
    counts[outcome as CodOutcome] += 1;
    if ((outcome === 'COD_SHORT' || outcome === 'COD_OVER') && isCompared(r)) findings.push(r);
  }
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

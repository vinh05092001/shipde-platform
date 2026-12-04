import type {
  LateDeliveryCheck,
  LateDeliveryFinding as LateDeliveryFindingView,
} from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { invalid } from './statement-input';

/** D4: the closed outcome vocabulary, one per statement line. */
export const LATE_OUTCOMES = [
  'ON_TIME',
  'LATE_SUSPECTED',
  'NOT_DELIVERED',
  'NO_SHIPMENT',
  'UNVERIFIABLE',
] as const;
export type LateOutcome = (typeof LATE_OUTCOMES)[number];
/** D2: the reference transit time is whole hours, at most 30 days. */
export const MAX_REFERENCE_HOURS = 720;
/** D3: no verified delivery policy or delay cause exists yet, so nothing is ever more than this. */
export const UNVERIFIED_EVIDENCE = ['DELIVERY_POLICY', 'DELAY_CAUSE'] as const;
/** The response lists the first late-delivery candidates in row order; every result stays stored. */
export const FINDING_LIST = 100;

export type LateShipment = { id: string; current_status: string };
/** D5: the earliest IN_TRANSIT and DELIVERED tracking events and the OUT_FOR_DELIVERY count. */
export type ShipmentTimeline = {
  picked_up_at: Date | null;
  delivered_at: Date | null;
  out_for_delivery_events: number;
};
export type LateResult = {
  shipment_id: string | null;
  outcome: LateOutcome;
  picked_up_at: Date | null;
  delivered_at: Date | null;
  transit_minutes: number | null;
  over_minutes: number | null;
  delivery_attempts: number | null;
};

const corrupt = (): never => {
  throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Kết quả kiểm tra giao trễ hỏng', false);
};

/** Strict percent-decoding: a malformed escape is null; `+` stays a literal `+`. */
function decoded(part: string): string | null {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

/**
 * D2: `reference_hours` is the only query parameter, given exactly once as a decimal integer
 * 1..720 without leading zeros. The raw query (after the first `?`, before `#`) is split by hand on
 * `&` and the first `=`, because URLSearchParams strips a second leading `?`, skips empty pairs and
 * reads `+` as a space. Field errors never echo the submitted value.
 */
export function referenceHours(url: string): number {
  const target = url.split('#')[0];
  const start = target.indexOf('?');
  const query = start < 0 ? '' : target.slice(start + 1);
  const values: (string | null)[] = [];
  for (const pair of query ? query.split('&') : []) {
    const eq = pair.indexOf('=');
    const key = decoded(eq < 0 ? pair : pair.slice(0, eq));
    if (key !== 'reference_hours') {
      invalid([{ field: 'query', code: 'UNKNOWN_PARAMETER', message: 'Có tham số không hỗ trợ' }]);
    }
    values.push(decoded(eq < 0 ? '' : pair.slice(eq + 1)));
  }
  if (values.length !== 1) {
    invalid([
      { field: 'reference_hours', code: 'REQUIRED', message: 'Cần đúng một số giờ tham chiếu' },
    ]);
  }
  const value = values[0];
  const hours = value !== null && /^[1-9][0-9]{0,2}$/.test(value) ? Number(value) : 0;
  if (hours < 1 || hours > MAX_REFERENCE_HOURS) {
    invalid([
      { field: 'reference_hours', code: 'OUT_OF_RANGE', message: 'Số giờ tham chiếu từ 1 đến 720' },
    ]);
  }
  return hours;
}

/**
 * D3–D6 (BR-AUD-05): a delivered parcel whose tracked transit time (first IN_TRANSIT event to first
 * DELIVERED event) is longer than the reference is a late-delivery candidate only. It carries no
 * money and is never verified: no approved delivery policy or delay-cause evidence exists yet.
 * Missing or contradictory tracking makes only this check UNVERIFIABLE (BR-AUD-02); nothing is
 * guessed.
 */
export function lateResult(
  reference: number,
  shipment: LateShipment | undefined,
  timeline: ShipmentTimeline | undefined
): LateResult {
  const none = {
    picked_up_at: null,
    delivered_at: null,
    transit_minutes: null,
    over_minutes: null,
    delivery_attempts: null,
  };
  if (!shipment) return { shipment_id: null, outcome: 'NO_SHIPMENT', ...none };
  if (shipment.current_status !== 'DELIVERED') {
    return { shipment_id: shipment.id, outcome: 'NOT_DELIVERED', ...none };
  }
  const picked = timeline?.picked_up_at ?? null;
  const delivered = timeline?.delivered_at ?? null;
  const attempts = timeline?.out_for_delivery_events ?? 0;
  if (!picked || !delivered || delivered.getTime() < picked.getTime()) {
    return {
      ...none,
      shipment_id: shipment.id,
      outcome: 'UNVERIFIABLE',
      picked_up_at: picked,
      delivered_at: delivered,
      delivery_attempts: attempts,
    };
  }
  const transit = Math.floor((delivered.getTime() - picked.getTime()) / 60_000);
  const over = transit - reference * 60;
  return {
    shipment_id: shipment.id,
    outcome: over > 0 ? 'LATE_SUSPECTED' : 'ON_TIME',
    picked_up_at: picked,
    delivered_at: delivered,
    transit_minutes: transit,
    over_minutes: over,
    delivery_attempts: attempts,
  };
}

export type StoredLateFinding = {
  row_number: number;
  waybill: string;
  reference_hours: number;
  shipment_id: string | null;
  outcome: string;
  picked_up_at: Date | null;
  delivered_at: Date | null;
  transit_minutes: number | null;
  over_minutes: number | null;
  delivery_attempts: number | null;
  created_by: string;
  created_at: Date;
};

function findingView(f: StoredLateFinding): LateDeliveryFindingView {
  if (
    f.shipment_id === null ||
    f.picked_up_at === null ||
    f.delivered_at === null ||
    f.transit_minutes === null ||
    f.over_minutes === null ||
    f.over_minutes < 1 ||
    f.delivery_attempts === null
  ) {
    return corrupt();
  }
  return {
    row_number: f.row_number,
    waybill: f.waybill,
    shipment_id: f.shipment_id,
    outcome: 'LATE_SUSPECTED',
    evidence_level: 'SUSPECTED',
    picked_up_at: f.picked_up_at.toISOString(),
    delivered_at: f.delivered_at.toISOString(),
    transit_minutes: f.transit_minutes,
    over_minutes: f.over_minutes,
    delivery_attempts: f.delivery_attempts,
  };
}

/** The stored results of one statement and reference as the response (D8). */
export function lateCheckView(
  statement: { id: string; carrier_account_id: string },
  reference: number,
  rows: StoredLateFinding[]
): LateDeliveryCheck {
  // A staged import has at least one line (IMP-04 CHECK); no stored row means corrupt input.
  if (!rows.length) return corrupt();
  const counts = Object.fromEntries(
    LATE_OUTCOMES.map((o) => [o, 0])
  ) as LateDeliveryCheck['counts'];
  for (const r of rows) {
    if (!Object.hasOwn(counts, r.outcome) || r.reference_hours !== reference) corrupt();
    counts[r.outcome as LateOutcome] += 1;
  }
  const findings = rows.filter((r) => r.outcome === 'LATE_SUSPECTED');
  return {
    import_id: statement.id,
    carrier_account_id: statement.carrier_account_id,
    reference_hours: reference,
    evidence_level: 'SUSPECTED',
    unverified_evidence: [...UNVERIFIED_EVIDENCE],
    line_count: rows.length,
    counts,
    findings: findings.slice(0, FINDING_LIST).map(findingView),
    findings_truncated: findings.length > FINDING_LIST,
    checked_by: rows[0].created_by,
    checked_at: rows[0].created_at.toISOString(),
  };
}

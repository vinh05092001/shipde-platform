import { formatStructuredLog } from '@shipde/config';
import type { CarrierPerformanceRow } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';

/** Contract carrier order; a carrier with no shipment in the window is not listed (D4). */
const CARRIERS = ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'] as const;
type Carrier = (typeof CARRIERS)[number];

/** D4: each canonical shipment status counts in exactly one outcome bucket. DRAFT is never read. */
const OUTCOME = {
  PICKING: 'in_progress',
  IN_TRANSIT: 'in_progress',
  OUT_FOR_DELIVERY: 'in_progress',
  DELIVERED: 'delivered',
  RETURNING: 'returned',
  RETURNED: 'returned',
  CANCELLED: 'cancelled',
  LOST: 'lost_or_damaged',
  DAMAGED: 'lost_or_damaged',
} as const;
type Outcome = (typeof OUTCOME)[keyof typeof OUTCOME];

const SETTLED_BUCKETS = ['delivered', 'returned', 'lost_or_damaged'] as const;
const settledBuckets = new Set<Outcome>(SETTLED_BUCKETS);
export const SETTLED_STATUSES = (Object.keys(OUTCOME) as (keyof typeof OUTCOME)[]).filter(
  (status) => settledBuckets.has(OUTCOME[status])
);

/** One in-scope group from the aggregate query: a carrier and status with its counts and sums. */
export type PerformanceGroup = {
  carrier_code: string;
  status: string;
  shipments: number;
  with_exception: number;
  charged_shipments: number;
  negative_fees: number;
  charged_total: bigint;
  quoted_of_charged: bigint;
};

type Totals = Record<Outcome, number> & {
  shipments: number;
  with_exception: number;
  charged_shipments: number;
  charged_total: bigint;
  quoted_of_charged: bigint;
};

const MAX = BigInt(Number.MAX_SAFE_INTEGER);

/** Stored data the report cannot state truthfully: a non-retryable 500, logged by class only. */
function corrupt(): never {
  console.error(
    formatStructuredLog({
      level: 'error',
      service: 'api',
      message: 'carrier performance: stored shipment data out of range',
    })
  );
  throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Không thể lập báo cáo hãng', false);
}

/** D5: integer VND; a value outside the safe integer range fails closed instead of rounding. */
function vnd(value: bigint, signed = false): number {
  if (value > MAX || value < (signed ? -MAX : 0n)) corrupt();
  return Number(value);
}

/** D4: a share in basis points (0-10000), rounded half up; null when nothing was measured. */
export function bps(part: number, whole: number): number | null {
  return whole === 0 ? null : Math.floor((part * 10000 * 2 + whole) / (whole * 2));
}

function empty(): Totals {
  return {
    shipments: 0,
    in_progress: 0,
    delivered: 0,
    returned: 0,
    cancelled: 0,
    lost_or_damaged: 0,
    with_exception: 0,
    charged_shipments: 0,
    charged_total: 0n,
    quoted_of_charged: 0n,
  };
}

function row(carrier_code: Carrier, t: Totals): CarrierPerformanceRow {
  const settled = SETTLED_BUCKETS.reduce((sum, outcome) => sum + t[outcome], 0);
  const charged_fee_total = vnd(t.charged_total);
  return {
    carrier_code,
    shipments: t.shipments,
    outcomes: {
      in_progress: t.in_progress,
      delivered: t.delivered,
      returned: t.returned,
      cancelled: t.cancelled,
      lost_or_damaged: t.lost_or_damaged,
    },
    settled,
    delivery_success_bps: bps(t.delivered, settled),
    return_bps: bps(t.returned, settled),
    with_exception: t.with_exception,
    exception_bps: bps(t.with_exception, t.shipments),
    cost: {
      charged_shipments: t.charged_shipments,
      charged_fee_total,
      average_charged_fee:
        t.charged_shipments === 0 ? null : vnd(t.charged_total / BigInt(t.charged_shipments)),
      quoted_fee_of_charged: vnd(t.quoted_of_charged),
      fee_variance_total: vnd(t.charged_total - t.quoted_of_charged, true),
    },
  };
}

/**
 * D4/D5: folds in-scope groups into one row per carrier. A status or carrier outside the contract,
 * or a negative or unsafe fee, fails closed: the report never shows a number it cannot stand by.
 */
export function performanceRows(groups: PerformanceGroup[]): CarrierPerformanceRow[] {
  const totals = new Map<Carrier, Totals>();
  for (const g of groups) {
    const carrier = CARRIERS.find((c) => c === g.carrier_code);
    const outcome = Object.hasOwn(OUTCOME, g.status)
      ? OUTCOME[g.status as keyof typeof OUTCOME]
      : undefined;
    if (!carrier || !outcome || g.negative_fees > 0) corrupt();
    const t = totals.get(carrier) ?? empty();
    t.shipments += g.shipments;
    t[outcome] += g.shipments;
    t.with_exception += g.with_exception;
    t.charged_shipments += g.charged_shipments;
    t.charged_total += g.charged_total;
    t.quoted_of_charged += g.quoted_of_charged;
    totals.set(carrier, t);
  }
  return CARRIERS.flatMap((c) => {
    const t = totals.get(c);
    return t ? [row(c, t)] : [];
  });
}

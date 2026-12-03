import type { ExceptionOutcomeCounts, ExceptionOutcomeMetrics } from '@shipde/contracts';
import { formatStructuredLog } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';

/** D2: every case status falls into exactly one outcome bucket. */
const BUCKET = new Map<string, 'open' | 'rescued' | 'returned' | 'unresolved'>([
  ['OPEN', 'open'],
  ['ASSIGNED', 'open'],
  ['CONTACTING', 'open'],
  ['WAITING_CUSTOMER', 'open'],
  ['REATTEMPT_REQUESTED', 'open'],
  ['WAITING_REATTEMPT', 'open'],
  ['RESCUED', 'rescued'],
  ['RETURNING', 'returned'],
  ['RETURNED', 'returned'],
  ['UNRESOLVED', 'unresolved'],
]);

/** Fixed order of the per-type rows, so an empty type still shows zero. */
export const EXCEPTION_TYPES = [
  'PICKUP_DELAY',
  'STUCK_IN_TRANSIT',
  'DELIVERY_FAIL',
  'STATUS_MISMATCH',
] as const;

/** D4: only a rescued failed delivery is a return the carrier would otherwise have started. */
const RETURN_AT_STAKE = 'DELIVERY_FAIL';

/** One row of the grouped SQL read: cases of one type and status at one branch/warehouse pair. */
export type OutcomeGroup = {
  branch_id: string | null;
  warehouse_id: string | null;
  exception_type: string;
  status: string;
  cases: bigint;
  seconds: bigint;
};

type Tally = { open: number; rescued: number; returned: number; unresolved: number; secs: number };

/** Unexpected data is logged once (no values) and refused with a non-retryable 500. */
function failClosed(): never {
  console.error(
    formatStructuredLog({
      level: 'error',
      service: 'api',
      message: 'Exception outcome metrics refused unexpected data',
      metadata: { error: 'OutcomeDataOutOfRange' },
    })
  );
  throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Không thể tính chỉ số xử lý ngoại lệ');
}

/** BigInt from PostgreSQL to a JS number; anything outside 0..MAX_SAFE_INTEGER fails closed. */
export function safeCount(value: bigint): number {
  if (typeof value !== 'bigint' || value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER))
    return failClosed();
  return Number(value);
}

function addSafe(a: number, b: number): number {
  const sum = a + b;
  return Number.isSafeInteger(sum) ? sum : failClosed();
}

/** Exact integer quotient, rounded down (D3): no floating-point division of large counts. */
const floorDiv = (a: bigint, b: number) => Number(a / BigInt(b));

function counts(t: Tally): ExceptionOutcomeCounts {
  const resolved = addSafe(addSafe(t.rescued, t.returned), t.unresolved);
  return {
    cases: addSafe(t.open, resolved),
    open: t.open,
    rescued: t.rescued,
    returned: t.returned,
    unresolved: t.unresolved,
    resolved,
    // D3: whole basis points, rounded down; null when nothing is resolved yet.
    rescue_rate_bps: resolved === 0 ? null : floorDiv(BigInt(t.rescued) * 10000n, resolved),
    avg_seconds_to_outcome: resolved === 0 ? null : floorDiv(BigInt(t.secs), resolved),
  };
}

const empty = (): Tally => ({ open: 0, rescued: 0, returned: 0, unresolved: 0, secs: 0 });

/**
 * Folds the in-scope groups into the totals and the four per-type rows. An unknown status or type
 * from the database fails closed instead of being dropped (no silent loss).
 */
export function outcomeMetrics(groups: OutcomeGroup[]): Omit<ExceptionOutcomeMetrics, 'window'> {
  const total = empty();
  const byType = new Map(EXCEPTION_TYPES.map((type) => [type as string, empty()]));
  let prevented = 0;
  for (const group of groups) {
    const bucket = BUCKET.get(group.status);
    const tally = byType.get(group.exception_type);
    if (!bucket || !tally) return failClosed();
    const cases = safeCount(group.cases);
    for (const t of [total, tally]) {
      t[bucket] = addSafe(t[bucket], cases);
      if (bucket !== 'open') t.secs = addSafe(t.secs, safeCount(group.seconds));
    }
    if (bucket === 'rescued' && group.exception_type === RETURN_AT_STAKE)
      prevented = addSafe(prevented, cases);
  }
  return {
    totals: { ...counts(total), prevented_returns: prevented },
    by_type: EXCEPTION_TYPES.map((exception_type) => ({
      exception_type,
      ...counts(byType.get(exception_type) as Tally),
    })),
  };
}

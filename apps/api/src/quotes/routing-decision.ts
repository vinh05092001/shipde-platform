import type { ComparedOption } from './quote-comparison';

/** FEAT-SEL-03 D2: the policy names which comparison badge it routes to first. */
export const ROUTING_STRATEGIES = ['CHEAPEST', 'FASTEST', 'BALANCED'] as const;
export type RoutingStrategy = (typeof ROUTING_STRATEGIES)[number];

/** D4: an operator's choice of one compared option, by account and service. */
export interface RoutingOverride {
  carrier_account_id: string;
  service_code: string;
}

export interface OverrideOutcome extends RoutingOverride {
  status: 'APPLIED' | 'REJECTED';
  reason_code: 'OPTION_NOT_ELIGIBLE' | null;
}

export interface RoutingDecision {
  strategy: RoutingStrategy;
  source: 'POLICY' | 'OVERRIDE' | 'NONE';
  selected: ComparedOption | null;
  /** D3: every other eligible option, in the order a booking would fall back to them. */
  fallback: ComparedOption[];
  override: OverrideOutcome | null;
  reason_code: 'NO_ELIGIBLE_OPTION' | null;
}

type Ranked = { option: ComparedOption; order: number };
type Before = (a: Ranked, b: Ranked) => number;

const maxDays = (r: Ranked) => r.option.sla_days?.max_days ?? Number.POSITIVE_INFINITY;
const minDays = (r: Ranked) => r.option.sla_days?.min_days ?? Number.POSITIVE_INFINITY;
const fee = (r: Ranked) => r.option.total_fee_vnd;
const timedFirst = (a: Ranked, b: Ranked) =>
  Number(a.option.sla_days === null) - Number(b.option.sla_days === null);

/**
 * D2/D3: each order puts the option holding the matching FEAT-SEL-01 badge first and uses the same
 * tie-breaks (lower fee, shorter SLA, then account creation and carrier order). Options without an
 * SLA can never be fastest or balanced, so those orders rank them after every timed option, by fee.
 * The last key is the comparison position, so the order is total and deterministic.
 */
const ORDERS: Record<RoutingStrategy, Before> = {
  CHEAPEST: (a, b) => fee(a) - fee(b) || maxDays(a) - maxDays(b) || a.order - b.order,
  FASTEST: (a, b) =>
    timedFirst(a, b) ||
    maxDays(a) - maxDays(b) ||
    minDays(a) - minDays(b) ||
    fee(a) - fee(b) ||
    a.order - b.order,
  BALANCED: (a, b) =>
    timedFirst(a, b) ||
    (b.option.balanced_score ?? 0) - (a.option.balanced_score ?? 0) ||
    fee(a) - fee(b) ||
    maxDays(a) - maxDays(b) ||
    a.order - b.order,
};

/**
 * FEAT-SEL-03 A1: a pure routing decision over the options `compareQuotes` already judged bookable
 * (AVAILABLE and unexpired, BR-AVL-03). The policy ranks them; the first is selected and the rest
 * are the fallback chain. An override is applied only when it names one of those options; otherwise
 * it is reported REJECTED and the policy choice stands. Nothing is booked, stored or audited here.
 */
export function decideRoute(
  options: readonly ComparedOption[],
  strategy: RoutingStrategy,
  override: RoutingOverride | null
): RoutingDecision {
  const ranked = options
    .map((option, order) => ({ option, order }))
    .sort(ORDERS[strategy])
    .map((r) => r.option);
  const chosen = override
    ? ranked.find(
        (o) =>
          o.carrier_account_id.toLowerCase() === override.carrier_account_id.toLowerCase() &&
          o.service_code === override.service_code
      )
    : undefined;
  const outcome: OverrideOutcome | null = override && {
    carrier_account_id: override.carrier_account_id,
    service_code: override.service_code,
    status: chosen ? 'APPLIED' : 'REJECTED',
    reason_code: chosen ? null : 'OPTION_NOT_ELIGIBLE',
  };
  const selected = chosen ?? ranked[0] ?? null;
  return {
    strategy,
    source: chosen ? 'OVERRIDE' : selected ? 'POLICY' : 'NONE',
    selected,
    fallback: ranked.filter((o) => o !== selected),
    override: outcome,
    reason_code: selected ? null : 'NO_ELIGIBLE_OPTION',
  };
}

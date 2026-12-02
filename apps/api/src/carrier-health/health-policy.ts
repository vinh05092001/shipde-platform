/**
 * FEAT-CAR-07 A1 health policy. Thresholds are code constants (D3) so a change is reviewed and
 * versioned with the code that applies it.
 */

/** Normalized outcomes from CARRIER-ADAPTER.md; UNSUPPORTED makes no call and is not recorded. */
export const CALL_OUTCOMES = [
  'SUCCEEDED',
  'REJECTED',
  'OUTCOME_UNKNOWN',
  'TEMPORARILY_UNAVAILABLE',
] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];

/**
 * Connector failures (D2). A REJECTED call reached the carrier and got an answer, so it counts
 * as available; it is a business or credential problem owned by CAR-04/CAR-05, not an outage.
 */
export const FAILURE_OUTCOMES: readonly CallOutcome[] = [
  'OUTCOME_UNKNOWN',
  'TEMPORARILY_UNAVAILABLE',
];

export const HEALTH_POLICY = {
  /** Error rate and latency describe the last 15 minutes: recent enough to act on an incident. */
  windowMinutes: 15,
  /** Bounds the read to one week of events; older evidence no longer describes the connector. */
  lookbackHours: 168,
  /** Below 5 calls one failure would swing the rate by 20 % or more, so no rate verdict. */
  minSamples: 5,
  /** 1 in 20 calls failing already needs operator attention (DEGRADED). */
  degradedErrorRate: 0.05,
  /** Half of the calls failing means the connector cannot be relied on (DOWN). */
  downErrorRate: 0.5,
  /** p95 over 5 s leaves under 3 s of the 8 s default quote budget (SECURITY-NFR). */
  degradedP95Ms: 5000,
  /** Without a successful call for an hour, tracking and quote data are stale. */
  staleAfterMinutes: 60,
} as const;

export type HealthStatus = 'HEALTHY' | 'DEGRADED' | 'DOWN' | 'STALE' | 'UNKNOWN';

export interface CallStats {
  calls: number;
  failures: number;
  p50: number | null;
  p95: number | null;
  last_success_at: Date | null;
  last_failure_at: Date | null;
  last_call_at: Date | null;
}

export const NO_CALLS: CallStats = {
  calls: 0,
  failures: 0,
  p50: null,
  p95: null,
  last_success_at: null,
  last_failure_at: null,
  last_call_at: null,
};

/** Classifies on the exact ratio and the exact age in ms; only the reported values are rounded. */
function status(s: CallStats, ageMs: number | null): HealthStatus {
  const p = HEALTH_POLICY;
  if (!s.last_call_at) return 'UNKNOWN';
  const judged = s.calls >= p.minSamples;
  // The unrounded ratio: rounding to 4 decimals could lift 5000/10001 to 0.5 (DOWN).
  const rateAtLeast = (threshold: number) => judged && s.failures / s.calls >= threshold;
  if (rateAtLeast(p.downErrorRate)) return 'DOWN';
  if (ageMs === null || ageMs > p.staleAfterMinutes * 60_000) return 'STALE';
  if (rateAtLeast(p.degradedErrorRate) || (judged && (s.p95 ?? 0) >= p.degradedP95Ms)) {
    return 'DEGRADED';
  }
  return 'HEALTHY';
}

/** Pure projection of one account's call statistics at the evaluation time `now`. */
export function evaluate(s: CallStats, now: Date) {
  const rate = s.calls > 0 ? Math.round((s.failures / s.calls) * 10000) / 10000 : null;
  const ageMs = s.last_success_at ? Math.max(0, now.getTime() - s.last_success_at.getTime()) : null;
  return {
    status: status(s, ageMs),
    calls: s.calls,
    failures: s.failures,
    error_rate: rate,
    latency_p50_ms: s.p50,
    latency_p95_ms: s.p95,
    last_success_at: s.last_success_at?.toISOString() ?? null,
    last_failure_at: s.last_failure_at?.toISOString() ?? null,
    data_freshness_seconds: ageMs === null ? null : Math.floor(ageMs / 1000),
  };
}

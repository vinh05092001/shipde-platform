/** FEAT-CAR-08: one circuit, bulkhead and timeout per merchant, carrier account and capability. */
export interface IsolationKey {
  merchantId: string;
  accountId: string;
  capability: string;
}

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export interface IsolationPolicy {
  /** Consecutive counted failures that open the circuit. */
  failureThreshold: number;
  /** How long an open circuit fails fast before one half-open probe is allowed. */
  openMs: number;
  /** Concurrent calls one key may hold; the next call is refused instead of queued. */
  maxConcurrent: number;
  /** Per-call budget; the call's AbortSignal fires when it is exceeded. */
  timeoutMs: number;
}

/** D3: conservative initial values; the runbook owner may tune them per environment later. */
export const DEFAULT_ISOLATION_POLICY: IsolationPolicy = {
  failureThreshold: 5,
  openMs: 30_000,
  maxConcurrent: 4,
  timeoutMs: 10_000,
};

export const ISOLATION_POLICY = Symbol('ISOLATION_POLICY');
export const ISOLATION_CLOCK = Symbol('ISOLATION_CLOCK');

export type IsolationRefusal = 'CIRCUIT_OPEN' | 'BULKHEAD_FULL' | 'TIMEOUT';

/**
 * Raised by the isolation layer itself. CIRCUIT_OPEN and BULKHEAD_FULL never started the call,
 * so the outcome is TEMPORARILY_UNAVAILABLE. TIMEOUT may have reached the provider, so a command
 * caller must reconcile before any retry (OUTCOME_UNKNOWN).
 */
export class CarrierIsolationError extends Error {
  readonly code: 'CARRIER_UNAVAILABLE' | 'CARRIER_TIMEOUT';
  readonly outcome: 'TEMPORARILY_UNAVAILABLE' | 'OUTCOME_UNKNOWN';
  readonly callStarted: boolean;

  constructor(
    readonly reason: IsolationRefusal,
    readonly retryAfterMs?: number
  ) {
    super(`Carrier call refused: ${reason}`);
    this.name = 'CarrierIsolationError';
    this.callStarted = reason === 'TIMEOUT';
    this.code = this.callStarted ? 'CARRIER_TIMEOUT' : 'CARRIER_UNAVAILABLE';
    this.outcome = this.callStarted ? 'OUTCOME_UNKNOWN' : 'TEMPORARILY_UNAVAILABLE';
  }
}

export interface CircuitSnapshot {
  accountId: string;
  capability: string;
  state: CircuitState;
  consecutiveFailures: number;
  inFlight: number;
  retryAfterMs: number | null;
}

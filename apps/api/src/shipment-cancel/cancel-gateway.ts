/**
 * FEAT-SHP-06 carrier port for the cancel command (CARRIER-ADAPTER `cancelShipment` and
 * `getShipment`). Inputs are plain frozen data; answers are normalised here before the domain trusts
 * them, so an adapter can never hand the service a malformed or live object (D5).
 */
export const CARRIER_CANCEL_GATEWAY = Symbol('CARRIER_CANCEL_GATEWAY');

export interface CarrierCancelRequest {
  readonly merchant_id: string;
  readonly carrier_account_id: string;
  readonly carrier_code: string;
  readonly environment: string;
  readonly tracking_code: string;
  /** The cancel request id: stable across reconciliation attempts of one cancel. */
  readonly client_reference: string;
  readonly create_reference?: string;
  readonly reason_code?: string;
}

export const FAILURE_CODES = [
  'CARRIER_REJECTED',
  'CARRIER_UNSUPPORTED',
  'CARRIER_PARTNER_CONFIRMATION_REQUIRED',
  'CARRIER_UNAVAILABLE',
] as const;
export type FailureCode = (typeof FAILURE_CODES)[number];

/** SUCCEEDED, explicit REJECTED, NOT_SENT (no request left: unsupported or circuit open) or UNKNOWN. */
export type CancelOutcome =
  | { kind: 'SUCCEEDED' }
  | { kind: 'REJECTED' | 'NOT_SENT'; failure_code: FailureCode }
  | { kind: 'LOOKUP_UNSUPPORTED' }
  | { kind: 'OUTCOME_UNKNOWN' };

/** The carrier's own state of the waybill: cancelled there, still live there, or not known. */
export type CarrierState =
  | { kind: 'CANCELLED' }
  | { kind: 'ACTIVE' }
  | { kind: 'UNSUPPORTED' }
  | { kind: 'UNKNOWN' };

export interface CarrierCancelGateway {
  /** True only when a cancel adapter is wired for the carrier. */
  supportsCancel(carrier_code: string): boolean;
  /** True only when the adapter can read the waybill's state back (reconciliation). */
  supportsLookup(carrier_code: string): boolean;
  /**
   * `signal` aborts when the call outlives CARRIER_CALL_LIMIT_MS; an adapter must stop then (D6),
   * so no call of a request is still in flight once its PENDING row can be reclaimed.
   */
  cancel(request: CarrierCancelRequest, signal: AbortSignal): Promise<unknown>;
  lookup(request: CarrierCancelRequest, signal: AbortSignal): Promise<unknown>;
}

/**
 * The binding until carrier cancel adapters ship (D5): no carrier is wired, so every cancel takes
 * the safe fallback (MANUAL_REQUIRED, shipment unchanged). It never claims a carrier cancelled.
 */
export class UnconfirmedCancelGateway implements CarrierCancelGateway {
  supportsCancel(): boolean {
    return false;
  }
  supportsLookup(): boolean {
    return false;
  }
  cancel(): Promise<unknown> {
    return Promise.resolve({ kind: 'NOT_SENT', failure_code: 'CARRIER_UNSUPPORTED' });
  }
  lookup(): Promise<unknown> {
    return Promise.resolve({ kind: 'UNKNOWN' });
  }
}

/** How long the caller waits for the carrier; past it the answer shows the request still PENDING. */
export const CARRIER_DEADLINE_MS = 20_000;
/**
 * The life of one carrier phase (state read plus at most one cancel). Until it ends the request
 * stays PENDING and is never sent again; at it the call is aborted and the outcome is unknown (D6).
 */
export const CARRIER_CALL_LIMIT_MS = 30_000;
/** What `within` resolves to when the time ran out first. */
export const EXPIRED = Symbol('EXPIRED');
const FAILURES: readonly string[] = FAILURE_CODES;

function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' && Object.hasOwn(value, key)
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** Reads an adapter's cancel answer once into a new frozen outcome; anything unrecognised is UNKNOWN. */
export function normalizeCancel(raw: unknown): CancelOutcome {
  const kind = field(raw, 'kind');
  const failure = field(raw, 'failure_code');
  if (kind === 'SUCCEEDED') return Object.freeze({ kind });
  if (kind === 'NOT_SENT' && typeof failure === 'string' && FAILURES.includes(failure))
    return Object.freeze({ kind, failure_code: failure as FailureCode });
  // A rejection is an explicit carrier answer; an unrecognised code is still a rejection.
  if (kind === 'REJECTED') {
    const code = typeof failure === 'string' && FAILURES.includes(failure) ? failure : FAILURES[0];
    return Object.freeze({ kind, failure_code: code as FailureCode });
  }
  return Object.freeze({ kind: 'OUTCOME_UNKNOWN' });
}

export function normalizeState(raw: unknown): CarrierState {
  const kind = field(raw, 'kind');
  if (kind === 'CANCELLED' || kind === 'ACTIVE' || kind === 'UNSUPPORTED')
    return Object.freeze({ kind });
  return Object.freeze({ kind: 'UNKNOWN' });
}

/** Settles with `work`, or with EXPIRED after `ms`; the timer is cleared either way. */
export async function within<T>(work: Promise<T>, ms: number): Promise<T | typeof EXPIRED> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<typeof EXPIRED>((resolve) => {
    timer = setTimeout(() => resolve(EXPIRED), ms);
  });
  try {
    return await Promise.race([work, expired]);
  } finally {
    clearTimeout(timer);
  }
}

/** Runs one carrier call; a throw, a rejection or a malformed answer resolves to `fallback`. */
export function settle<T>(
  call: () => Promise<unknown>,
  normalize: (raw: unknown) => T,
  fallback: T
): Promise<T> {
  return Promise.resolve()
    .then(call)
    .then(normalize)
    .catch(() => fallback);
}

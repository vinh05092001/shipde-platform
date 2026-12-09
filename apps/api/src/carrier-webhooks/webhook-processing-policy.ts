const SECOND = 1000;
const MINUTE = 60 * SECOND;

export const PROCESSING_LIMITS = {
  intervalMs: 2 * SECOND,
  batchSize: 100,
  budgetMs: 5 * SECOND,
  leaseMs: MINUTE,
};

export const MAX_ATTEMPTS = 8;
export const RETRY_BASE_MS = 30 * SECOND;
export const RETRY_CAP_MS = 60 * MINUTE;

/** Reason codes written to `last_error`; never a driver message or payload text. */
export type ProcessingError =
  /** No shipment of the delivering account has the waybill (yet): retried. */
  | 'SHIPMENT_NOT_FOUND'
  /** Unexpected failure while applying (database, lock timeout): retried. */
  | 'PROCESSING_ERROR'
  /** The body is not the carrier's callback shape or its scan is out of range: dead at once. */
  | 'INVALID_PAYLOAD';

/** UNMAPPED reasons: kept, never dropped, never retried automatically. */
export type UnmappedCode = 'NO_PAYLOAD_ADAPTER' | 'NO_EFFECTIVE_VERSION' | 'RAW_STATUS_NOT_MAPPED';

/** Exponential backoff after the given attempt number (1 = first failure), capped. */
export function retryDelayMs(attempt: number): number {
  const exponent = Math.min(Math.max(attempt, 1) - 1, 20);
  return Math.min(RETRY_BASE_MS * 2 ** exponent, RETRY_CAP_MS);
}

export type FailureDecision =
  | { status: 'FAILED'; attempts: number; delayMs: number }
  | { status: 'DEAD_LETTER'; attempts: number };

/** What a failed attempt becomes: another try later, or a dead letter. */
export function failureDecision(previousAttempts: number, error: ProcessingError): FailureDecision {
  const attempts = previousAttempts + 1;
  if (error === 'INVALID_PAYLOAD' || attempts >= MAX_ATTEMPTS)
    return { status: 'DEAD_LETTER', attempts };
  return { status: 'FAILED', attempts, delayMs: retryDelayMs(attempts) };
}

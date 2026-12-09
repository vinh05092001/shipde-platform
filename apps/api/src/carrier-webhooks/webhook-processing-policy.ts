/**
 * FEAT-TRK-01 processing slice (D11): bounds and retry policy of the stored-delivery processor.
 * Pure values and functions so the policy is unit-tested without a database.
 */
const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** Stored in `carrier_webhook_processing.status`; the migration CHECK holds the same list. */
export const PROCESSING_STATUSES = [
  'PENDING',
  'FAILED',
  'PROCESSED',
  'UNMAPPED',
  'DEAD_LETTER',
] as const;
export type ProcessingStatus = (typeof PROCESSING_STATUSES)[number];

/**
 * One tick claims at most `batchSize` due deliveries per batch and keeps claiming while batches
 * come back full, up to `maxBatchesPerTick`. A crashed claimer's rows are due again after the lease.
 */
export const PROCESSING_LIMITS = {
  intervalMs: 2 * SECOND,
  batchSize: 100,
  maxBatchesPerTick: 10,
  leaseMs: 5 * MINUTE,
};

/** Attempts before a delivery is dead-lettered and shown on /admin/jobs. */
export const MAX_ATTEMPTS = 8;
export const RETRY_BASE_MS = 30 * SECOND;
export const RETRY_CAP_MS = 60 * MINUTE;

/** Outbox event type of a dead letter: listed by /admin/jobs, claimed by no dispatcher. */
export const DEAD_LETTER_EVENT_TYPE = 'carrier_webhook.processing_dead_letter';

/** Reason codes written to `last_error`; never a driver message or payload text. */
export type ProcessingError =
  /** No shipment of the delivering account has the waybill (yet): retried. */
  | 'SHIPMENT_NOT_FOUND'
  /** Unexpected failure while applying (database, lock timeout): retried. */
  | 'PROCESSING_ERROR'
  /** The body is not the carrier's callback shape or its scan is out of range: dead at once. */
  | 'INVALID_PAYLOAD'
  /** The waybill belongs to another account or carrier of the shop: dead at once. */
  | 'SHIPMENT_ACCOUNT_MISMATCH';

/** UNMAPPED reasons: kept, never dropped, never retried automatically. */
export type UnmappedCode = 'NO_PAYLOAD_ADAPTER' | 'NO_EFFECTIVE_VERSION' | 'RAW_STATUS_NOT_MAPPED';

const PERMANENT = new Set<ProcessingError>(['INVALID_PAYLOAD', 'SHIPMENT_ACCOUNT_MISMATCH']);

export function isPermanent(error: ProcessingError): boolean {
  return PERMANENT.has(error);
}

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
  const attempts = Math.min(previousAttempts + 1, 1000);
  if (isPermanent(error) || attempts >= MAX_ATTEMPTS) return { status: 'DEAD_LETTER', attempts };
  return { status: 'FAILED', attempts, delayMs: retryDelayMs(attempts) };
}

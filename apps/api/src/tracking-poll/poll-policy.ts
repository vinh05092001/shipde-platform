import { ShipmentStatusEnum } from '@prisma/client';
import type { CallOutcome } from '../carrier-health/health-policy';
import type { PollResult } from './tracking-source';

/** Stored in tracking_poll_states.last_outcome; the migration CHECK holds the same list. */
export const POLL_OUTCOMES = [
  'SUCCEEDED',
  'FINAL',
  'SKIPPED',
  'NOT_FOUND',
  'REJECTED',
  'RATE_LIMITED',
  'UNAVAILABLE',
  'INVALID_RESPONSE',
  'TIMEOUT',
  'DEFERRED',
] as const;
export type PollOutcome = (typeof POLL_OUTCOMES)[number];

const MINUTE = 60_000;

/** D5: bounded work per run; a larger backlog drains over the following runs. */
export const POLL_LIMITS = { batchSize: 50, seedSize: 200, leaseMs: 15 * MINUTE };
export type PollLimits = typeof POLL_LIMITS;

/** D6: when a shipment is polled again after each outcome. */
export const SUCCESS_INTERVAL_MS = 60 * MINUTE;
export const FAILURE_BASE_MS = 5 * MINUTE;
export const FAILURE_CAP_MS = 6 * 60 * MINUTE;
export const MIN_DEFER_MS = MINUTE;
const MAX_FAILURES = 1000;

/** D7: an answer with more events, or one malformed event, is INVALID_RESPONSE as a whole. */
export const MAX_POLLED_EVENTS = 500;
export const MAX_FUTURE_SKEW_MS = 10 * MINUTE;
const EARLIEST_MS = Date.UTC(2000, 0, 1);
const MAX_RAW_STATUS = 128;

/** D2: carrier-created shipments not yet final. DRAFT has no carrier waybill yet. */
export const POLLABLE: readonly ShipmentStatusEnum[] = [
  'PICKING',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'RETURNING',
];

/** Canonical statuses an adapter may report; DRAFT is never a carrier scan. */
const CANONICAL = new Set<string>(
  Object.values(ShipmentStatusEnum).filter((status) => status !== 'DRAFT')
);
const REFUSALS = new Set<unknown>([
  'NOT_FOUND',
  'REJECTED',
  'RATE_LIMITED',
  'UNAVAILABLE',
  'INVALID_RESPONSE',
]);
// C0/C1 controls (PostgreSQL refuses NUL) and lone surrogates (not valid UTF-8).
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export type CheckedEvent = {
  raw_status: string;
  normalized_status: ShipmentStatusEnum;
  occurred_at: Date;
};
export type CheckedResult =
  | { kind: 'EVENTS'; events: CheckedEvent[]; unmapped: number }
  | { kind: Exclude<PollResult['kind'], 'EVENTS'> };

const invalid = { kind: 'INVALID_RESPONSE' } as const;

function rawStatus(value: unknown): value is string {
  if (typeof value !== 'string' || CONTROL.test(value) || LONE_SURROGATE.test(value)) return false;
  const length = [...value].length;
  return length >= 1 && length <= MAX_RAW_STATUS;
}

function occurredAt(value: unknown, nowMs: number): Date | null {
  if (!(value instanceof Date)) return null;
  const ms = value.getTime();
  if (!Number.isFinite(ms) || ms < EARLIEST_MS || ms > nowMs + MAX_FUTURE_SKEW_MS) return null;
  return new Date(ms);
}

/**
 * D7: the adapter's answer is untrusted input. Every field is read once and type-checked; the
 * result is a fresh copy. Events without a canonical status are counted, not stored (D4), and
 * repeats of one (raw status, occurrence time) pair collapse to the first.
 */
export function checkResult(result: unknown, nowMs: number): CheckedResult {
  const kind: unknown = (result as { kind?: unknown } | null)?.kind;
  if (REFUSALS.has(kind)) return { kind: kind as Exclude<PollResult['kind'], 'EVENTS'> };
  if (kind !== 'EVENTS') return invalid;
  const list: unknown = (result as { events?: unknown }).events;
  if (!Array.isArray(list) || list.length > MAX_POLLED_EVENTS) return invalid;
  const events: CheckedEvent[] = [];
  const seen = new Set<string>();
  let unmapped = 0;
  for (let i = 0; i < list.length; i++) {
    const item = list[i] as {
      raw_status?: unknown;
      status?: unknown;
      occurred_at?: unknown;
    } | null;
    if (typeof item !== 'object' || item === null) return invalid;
    const raw = item.raw_status;
    const status = item.status;
    const at = occurredAt(item.occurred_at, nowMs);
    if (!rawStatus(raw) || !at) return invalid;
    if (status === null) {
      unmapped += 1;
      continue;
    }
    if (typeof status !== 'string' || !CANONICAL.has(status)) return invalid;
    const key = `${raw}\u0000${at.getTime()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({
      raw_status: raw,
      normalized_status: status as ShipmentStatusEnum,
      occurred_at: at,
    });
  }
  return { kind: 'EVENTS', events, unmapped };
}

/** D6: consecutive failures after this outcome; deferrals and skips leave the count alone. */
export function failuresAfter(outcome: PollOutcome, previous: number): number {
  if (outcome === 'SUCCEEDED' || outcome === 'FINAL') return 0;
  if (outcome === 'DEFERRED' || outcome === 'SKIPPED') return previous;
  return Math.min(previous + 1, MAX_FAILURES);
}

/** D6: milliseconds until the next poll, or null when the shipment is no longer polled. */
export function nextDelayMs(outcome: PollOutcome, failures: number, retryAfterMs = 0) {
  if (outcome === 'FINAL' || outcome === 'SKIPPED') return null;
  if (outcome === 'SUCCEEDED') return SUCCESS_INTERVAL_MS;
  if (outcome === 'DEFERRED') return Math.min(Math.max(retryAfterMs, MIN_DEFER_MS), FAILURE_CAP_MS);
  if (outcome === 'REJECTED') return FAILURE_CAP_MS;
  const exponent = Math.min(Math.max(failures, 1) - 1, 20);
  return Math.min(FAILURE_BASE_MS * 2 ** exponent, FAILURE_CAP_MS);
}

/**
 * Connector health outcome (FEAT-CAR-07) of a call that started; null when no call was made.
 * An answer, even a refusal or a malformed one, proves the provider was reachable.
 */
export function healthOutcome(outcome: PollOutcome): CallOutcome | null {
  if (outcome === 'DEFERRED' || outcome === 'SKIPPED') return null;
  if (outcome === 'TIMEOUT') return 'OUTCOME_UNKNOWN';
  if (outcome === 'UNAVAILABLE' || outcome === 'RATE_LIMITED') return 'TEMPORARILY_UNAVAILABLE';
  if (outcome === 'REJECTED' || outcome === 'INVALID_RESPONSE') return 'REJECTED';
  return 'SUCCEEDED';
}

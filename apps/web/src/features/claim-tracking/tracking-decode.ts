import type { ClaimAcceptedUnpaid, ClaimTracking, ClaimTrackingEvent } from '@shipde/contracts';
import { isTimestamp } from '../exceptions/timestamp';

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const hasExactly = (v: Json, keys: readonly string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const isAmount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isOneOf = (v: unknown, values: readonly string[]) =>
  typeof v === 'string' && values.includes(v);
/** A time and its whole days: both null, or a valid date-time with a non-negative integer. */
const isAged = (at: unknown, days: unknown) =>
  at === null ? days === null : isTimestamp(at) && isAmount(days);

const CLAIM_STATUSES = ['DRAFT', 'SUBMITTED', 'IN_REVIEW', 'ACCEPTED', 'REJECTED', 'CLOSED'];
const MAX_EVENTS = 200;
const TRACKING_KEYS = [
  'claim_id',
  'claim_status',
  'carrier_reference',
  'requested_amount',
  'accepted_amount',
  'recovered_amount',
  'as_of',
  'submitted_at',
  'days_since_submission',
  'last_response_at',
  'days_since_last_response',
  'accepted_unpaid',
  'events',
  'events_truncated',
] as const;
const EVENT_KEYS = [
  'event_id',
  'claim_id',
  'kind',
  'carrier_reference',
  'outcome',
  'accepted_amount',
  'claim_status',
  'recorded_by',
  'recorded_at',
] as const;
/** A recorded reference: OpenAPI publishes a plain string, so only an empty one is refused. */
const isReference = (v: unknown) => typeof v === 'string' && v !== '';

/**
 * One step, closed, for `claimId`, shaped as its kind (D15, the A1 table CHECK): a reference step
 * carries a reference only and leaves the claim IN_REVIEW; a response carries an outcome and an
 * accepted total and leaves it ACCEPTED or REJECTED; a supplement carries neither and re-files it.
 */
export function isEvent(v: unknown, claimId: string): v is ClaimTrackingEvent {
  if (!isRecord(v) || !hasExactly(v, EVENT_KEYS)) return false;
  const common =
    isUuid(v.event_id) &&
    isUuid(v.claim_id) &&
    v.claim_id.toLowerCase() === claimId &&
    isUuid(v.recorded_by) &&
    isTimestamp(v.recorded_at);
  if (!common) return false;
  if (v.kind === 'CARRIER_REFERENCE')
    return (
      isReference(v.carrier_reference) &&
      v.outcome === null &&
      v.accepted_amount === null &&
      v.claim_status === 'IN_REVIEW'
    );
  if (v.kind === 'CARRIER_RESPONSE')
    return (
      v.carrier_reference === null &&
      isOneOf(v.outcome, ['ACCEPTED_FULL', 'ACCEPTED_PARTIAL', 'REJECTED']) &&
      isAmount(v.accepted_amount) &&
      isOneOf(v.claim_status, ['ACCEPTED', 'REJECTED'])
    );
  if (v.kind === 'SUPPLEMENT')
    return (
      v.carrier_reference === null &&
      v.outcome === null &&
      v.accepted_amount === null &&
      v.claim_status === 'SUBMITTED'
    );
  return false;
}

/** `ClaimAcceptedUnpaid` closed (positive tier or null), or null itself (D15). */
function isUnpaid(v: unknown): v is ClaimAcceptedUnpaid | null {
  if (v === null) return true;
  if (!isRecord(v) || !hasExactly(v, ['accepted_at', 'days', 'aging_tier'])) return false;
  const tier = v.aging_tier;
  return isAged(v.accepted_at, v.days) && (tier === null || (isAmount(tier) && tier >= 1));
}

/**
 * `ClaimTrackingResponse` exactly as OpenAPI publishes it, for `claimId` (D15); null for anything
 * else, so an off-contract 200 is never shown as the claim's state.
 */
export function decodeTracking(body: unknown, claimId: string): ClaimTracking | null {
  if (!isRecord(body) || !hasExactly(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (!isRecord(meta) || !hasExactly(meta, ['correlation_id'])) return null;
  if (typeof meta.correlation_id !== 'string') return null;
  if (!isRecord(data) || !hasExactly(data, TRACKING_KEYS)) return null;
  const claim = claimId.toLowerCase();
  const ok =
    isUuid(data.claim_id) &&
    data.claim_id.toLowerCase() === claim &&
    isOneOf(data.claim_status, CLAIM_STATUSES) &&
    (data.carrier_reference === null || isReference(data.carrier_reference)) &&
    isAmount(data.requested_amount) &&
    isAmount(data.accepted_amount) &&
    isAmount(data.recovered_amount) &&
    isTimestamp(data.as_of) &&
    isAged(data.submitted_at, data.days_since_submission) &&
    isAged(data.last_response_at, data.days_since_last_response) &&
    isUnpaid(data.accepted_unpaid) &&
    Array.isArray(data.events) &&
    data.events.length <= MAX_EVENTS &&
    data.events.every((e) => isEvent(e, claim)) &&
    typeof data.events_truncated === 'boolean';
  return ok ? (data as unknown as ClaimTracking) : null;
}

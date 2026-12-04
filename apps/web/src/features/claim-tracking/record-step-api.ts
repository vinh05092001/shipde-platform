import type { ClaimTrackingEvent } from '@shipde/contracts';
import { clientRequestId } from '../claim-policies/claim-policies-api';
import {
  ownerEpoch,
  sessionRequest,
  stillOwns,
  type SessionAnswer,
  type SessionOwner,
} from '../claim-policies/session-request';
import { correlationOf } from './tracking-api';
import { isEvent } from './tracking-decode';

/** One closed `ClaimTrackingInput` body (D2), as the section sends it (D18). */
export type StepCommand =
  | { kind: 'CARRIER_REFERENCE'; carrier_reference: string }
  | { kind: 'CARRIER_RESPONSE'; outcome: 'ACCEPTED_FULL' | 'REJECTED' }
  | { kind: 'CARRIER_RESPONSE'; outcome: 'ACCEPTED_PARTIAL'; accepted_amount: number }
  | { kind: 'SUPPLEMENT' };

/**
 * Every outcome of one record request (D20). `recorded` and each D3-D5 refusal settle the command;
 * `forbidden`, `not-found` and `replaced` lock the forms; `session` signs out; `unknown` may or may
 * not have been recorded and keeps the key for a retry (D19).
 */
export type RecordKind =
  | 'recorded'
  | 'reference-set'
  | 'reference-required'
  | 'incomplete'
  | 'decrease'
  | 'state'
  | 'key-conflict'
  | 'out-of-range'
  | 'rejected'
  | 'forbidden'
  | 'not-found'
  | 'session'
  | 'replaced'
  | 'unknown';

export interface RecordOutcome {
  kind: RecordKind;
  correlationId: string;
  event?: ClaimTrackingEvent;
  replayed?: boolean;
  /** For `replaced`: the POST went out before the swap was seen, so it may be recorded. */
  sent?: boolean;
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const hasExactly = (v: Json, keys: readonly string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

/** Whether the recorded step is the one `command` asked for (D18). */
function matches(event: ClaimTrackingEvent, command: StepCommand): boolean {
  if (event.kind !== command.kind) return false;
  if (command.kind === 'CARRIER_REFERENCE')
    return event.carrier_reference === command.carrier_reference;
  if (command.kind === 'SUPPLEMENT') return true;
  if (event.outcome !== command.outcome) return false;
  if (command.outcome === 'ACCEPTED_PARTIAL')
    return event.accepted_amount === command.accepted_amount;
  return command.outcome === 'REJECTED' ? event.accepted_amount === 0 : true;
}

/** A closed `ClaimTrackingEventResponse` for `claimId` whose step is `command` (D18), else null. */
export function decodeRecorded(
  body: unknown,
  claimId: string,
  command: StepCommand
): { event: ClaimTrackingEvent; replayed: boolean } | null {
  if (!isRecord(body) || !hasExactly(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (!isRecord(meta) || !hasExactly(meta, ['correlation_id', 'replayed'])) return null;
  if (typeof meta.correlation_id !== 'string' || typeof meta.replayed !== 'boolean') return null;
  if (!isEvent(data, claimId.toLowerCase()) || !matches(data, command)) return null;
  return { event: data, replayed: meta.replayed };
}

const CONFLICT_KIND: Record<string, RecordKind> = {
  CLAIM_REFERENCE_ALREADY_SET: 'reference-set',
  CLAIM_REFERENCE_REQUIRED: 'reference-required',
  CLAIM_INCOMPLETE: 'incomplete',
  CLAIM_ACCEPTANCE_DECREASE: 'decrease',
  INVALID_STATE_TRANSITION: 'state',
  IDEMPOTENCY_CONFLICT: 'key-conflict',
};

const errorOf = (body: unknown): Json | null =>
  isRecord(body) && isRecord(body.error) ? body.error : null;

/** A 400 that names `accepted_amount` with `OUT_OF_RANGE` (D3: a partial total too high). */
function outOfRange(body: unknown): boolean {
  const fields = errorOf(body)?.fields;
  return (
    Array.isArray(fields) &&
    fields.some((d) => isRecord(d) && d.field === 'accepted_amount' && d.code === 'OUT_OF_RANGE')
  );
}

/** The outcome of one answer to `command` on `claimId` (D20). Never reads `error.message`. */
export function recordOutcomeOf(
  answer: SessionAnswer,
  claimId: string,
  command: StepCommand,
  fallback: string
): RecordOutcome {
  const correlationId = correlationOf(answer, fallback);
  if (answer.outcome === 'replaced')
    return { kind: 'replaced', correlationId, sent: answer.status !== null || !!answer.sent };
  if (answer.outcome === 'expired') return { kind: 'session', correlationId };
  const { status, body } = answer;
  if (status === 200) {
    const decoded = decodeRecorded(body, claimId, command);
    return decoded
      ? { kind: 'recorded', correlationId, ...decoded }
      : { kind: 'unknown', correlationId };
  }
  if (status === 403) return { kind: 'forbidden', correlationId };
  if (status === 404) return { kind: 'not-found', correlationId };
  if (status === 400)
    return { kind: outOfRange(body) ? 'out-of-range' : 'rejected', correlationId };
  if (status === 413) return { kind: 'rejected', correlationId };
  if (status === 409) {
    const code = errorOf(body)?.code;
    const kind = typeof code === 'string' && Object.hasOwn(CONFLICT_KIND, code);
    return { kind: kind ? CONFLICT_KIND[code] : 'unknown', correlationId };
  }
  return { kind: 'unknown', correlationId };
}

/** POST /api/v1/claims/{id}/tracking-events with `command` and `key` (D18, D19). Never throws. */
export async function recordStep(
  owner: SessionOwner | null,
  claimId: string,
  command: StepCommand,
  key: string
): Promise<RecordOutcome> {
  const fallback = clientRequestId();
  const since = ownerEpoch();
  try {
    const answer = await sessionRequest(
      owner,
      `/api/v1/claims/${encodeURIComponent(claimId)}/tracking-events`,
      {
        method: 'POST',
        body: JSON.stringify(command),
        headers: { 'Idempotency-Key': key },
        // Never aborted: an answer after the screen left is not shown, but its 401 still signs out.
        signal: new AbortController().signal,
      }
    );
    return recordOutcomeOf(answer, claimId, command, fallback);
  } catch {
    // A network failure: the POST may have gone out. After an owner change it is `replaced`.
    if (!stillOwns(owner, since)) return { kind: 'replaced', correlationId: fallback, sent: true };
    return { kind: 'unknown', correlationId: fallback };
  }
}

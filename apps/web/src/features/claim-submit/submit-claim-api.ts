import { capabilityOffOf } from '@/features/shop-entitlements/capability-off';
import type { ClaimSubmission } from '@shipde/contracts';
import { clientRequestId } from '../claim-policies/claim-policies-api';
import {
  ownerEpoch,
  sessionRequest,
  stillOwns,
  type SessionAnswer,
  type SessionOwner,
} from '../claim-policies/session-request';
import { isTimestamp } from '../exceptions/timestamp';

/**
 * Every outcome of one submit request (D12). `submitted`, `already`, `expired`, `incomplete`,
 * `policy`, `evidence` (A2, D16) and `rejected` settle the claim screen; `forbidden` and `not-found` lock it; `session` signs out;
 * `replaced` is a session another tab replaced; `unknown` may or may not have been recorded.
 */
export type SubmitKind =
  | 'submitted'
  | 'already'
  | 'expired'
  | 'deadline-unset'
  | 'incomplete'
  | 'policy'
  | 'evidence'
  | 'rejected'
  | 'forbidden'
  | 'capability-off'
  | 'not-found'
  | 'session'
  | 'replaced'
  | 'unknown';

export interface SubmitOutcome {
  kind: SubmitKind;
  correlationId: string;
  submission?: ClaimSubmission;
  replayed?: boolean;
  /** For `replaced`: the POST went out before the swap was seen, so it may be recorded. */
  sent?: boolean;
}

/** 32 lowercase hex characters: inside D2's 16-128 printable ASCII on every origin (D10). */
export function newIdempotencyKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown) => typeof v === 'string' && UUID.test(v);
const hasExactly = (v: Json, keys: string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const SUBMISSION_KEYS = [
  'submission_id',
  'claim_id',
  'claim_status',
  'mode',
  'carrier_status',
  'submitted_by',
  'submitted_at',
];

/** `ClaimSubmissionResponse` exactly as OpenAPI publishes it (closed objects), for `claimId`. */
export function decodeSubmission(
  body: unknown,
  claimId: string
): { submission: ClaimSubmission; replayed: boolean } | null {
  if (!isRecord(body) || !hasExactly(body, ['data', 'meta'])) return null;
  const { data, meta } = body;
  if (!isRecord(meta) || !hasExactly(meta, ['correlation_id', 'replayed'])) return null;
  if (typeof meta.correlation_id !== 'string' || typeof meta.replayed !== 'boolean') return null;
  if (!isRecord(data) || !hasExactly(data, SUBMISSION_KEYS)) return null;
  const ok =
    isUuid(data.submission_id) &&
    isUuid(data.claim_id) &&
    String(data.claim_id).toLowerCase() === claimId.toLowerCase() &&
    data.claim_status === 'SUBMITTED' &&
    data.mode === 'CONFIRMED' &&
    data.carrier_status === 'MANUAL_REQUIRED' &&
    isUuid(data.submitted_by) &&
    isTimestamp(data.submitted_at);
  return ok ? { submission: data as unknown as ClaimSubmission, replayed: meta.replayed } : null;
}

/** Body `meta.correlation_id`, else the `x-correlation-id` header, else the request's own (D13). */
function correlationOf(answer: SessionAnswer, fallback: string): string {
  const meta = isRecord(answer.body) && isRecord(answer.body.meta) ? answer.body.meta : null;
  const id = meta?.correlation_id;
  if (typeof id === 'string' && id.trim() !== '') return id;
  return answer.headerCorrelation || fallback;
}

const CONFLICT_KIND: Record<string, SubmitKind> = {
  CLAIM_ALREADY_SUBMITTED: 'already',
  INVALID_STATE_TRANSITION: 'already',
  CLAIM_DEADLINE_PASSED: 'expired',
  CLAIM_DEADLINE_NOT_RECORDED: 'deadline-unset',
  CLAIM_INCOMPLETE: 'incomplete',
  CLAIM_POLICY_NOT_APPROVED: 'policy',
  CLAIM_EVIDENCE_INCOMPLETE: 'evidence',
};

/** The outcome of one answer for the claim `claimId` (D12). Never reads `error.message`. */
export function outcomeOf(answer: SessionAnswer, claimId: string, fallback: string): SubmitOutcome {
  const correlationId = correlationOf(answer, fallback);
  if (answer.outcome === 'replaced')
    return { kind: 'replaced', correlationId, sent: answer.status !== null || !!answer.sent };
  if (answer.outcome === 'expired') return { kind: 'session', correlationId };
  const { status, body } = answer;
  if (status === 200) {
    const decoded = decodeSubmission(body, claimId);
    return decoded
      ? { kind: 'submitted', correlationId, ...decoded }
      : { kind: 'unknown', correlationId };
  }
  if (status === 403) {
    // FEAT-ADM-06 (QA 10/12 N1): CLAIMS switched off by the platform is not a role refusal.
    return { kind: capabilityOffOf(body) ? 'capability-off' : 'forbidden', correlationId };
  }
  if (status === 404) return { kind: 'not-found', correlationId };
  if (status === 400 || status === 413) return { kind: 'rejected', correlationId };
  if (status === 409) {
    const error = isRecord(body) && isRecord(body.error) ? body.error : null;
    const code = typeof error?.code === 'string' ? error.code : '';
    return {
      kind: (Object.hasOwn(CONFLICT_KIND, code) && CONFLICT_KIND[code]) || 'unknown',
      correlationId,
    };
  }
  return { kind: 'unknown', correlationId };
}

/** POST /api/v1/claims/{id}/submit with `{"confirm":true}` and `key` (D10). Never throws. */
export async function submitClaim(
  owner: SessionOwner | null,
  claimId: string,
  key: string,
  signal: AbortSignal
): Promise<SubmitOutcome> {
  const fallback = clientRequestId();
  const since = ownerEpoch();
  try {
    const answer = await sessionRequest(
      owner,
      `/api/v1/claims/${encodeURIComponent(claimId)}/submit`,
      { method: 'POST', body: '{"confirm":true}', headers: { 'Idempotency-Key': key }, signal }
    );
    return outcomeOf(answer, claimId, fallback);
  } catch {
    // A network failure: the POST may have gone out. After an owner change it is `replaced`.
    if (!stillOwns(owner, since)) return { kind: 'replaced', correlationId: fallback, sent: true };
    return { kind: 'unknown', correlationId: fallback };
  }
}

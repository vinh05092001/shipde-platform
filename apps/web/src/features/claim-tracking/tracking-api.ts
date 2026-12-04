import type { ClaimTracking } from '@shipde/contracts';
import { clientRequestId } from '../claim-policies/claim-policies-api';
import {
  ownerEpoch,
  sessionRequest,
  stillOwns,
  type SessionAnswer,
  type SessionOwner,
} from '../claim-policies/session-request';
import { decodeTracking } from './tracking-decode';

/**
 * Every outcome of one tracking read (D16). `loaded` shows the section; `forbidden` and
 * `not-found` lock it; `session` signs out; `replaced` is a session another tab replaced;
 * `unknown` (any other answer, a network error, an off-contract 200) offers the same read again.
 */
export type TrackingKind =
  | 'loaded'
  | 'forbidden'
  | 'not-found'
  | 'session'
  | 'replaced'
  | 'unknown';

export interface TrackingOutcome {
  kind: TrackingKind;
  correlationId: string;
  tracking?: ClaimTracking;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Body `meta.correlation_id`, else the `x-correlation-id` header, else the client's own (D16). */
export function correlationOf(answer: SessionAnswer, fallback: string): string {
  const meta = isRecord(answer.body) && isRecord(answer.body.meta) ? answer.body.meta : null;
  const id = meta?.correlation_id;
  if (typeof id === 'string' && id.trim() !== '') return id;
  return answer.headerCorrelation || fallback;
}

/** The outcome of one answer for the claim `claimId` (D16). Never reads `error.message`. */
export function trackingOutcomeOf(
  answer: SessionAnswer,
  claimId: string,
  fallback: string
): TrackingOutcome {
  const correlationId = correlationOf(answer, fallback);
  if (answer.outcome === 'replaced') return { kind: 'replaced', correlationId };
  if (answer.outcome === 'expired') return { kind: 'session', correlationId };
  if (answer.status === 200) {
    const tracking = decodeTracking(answer.body, claimId);
    return tracking
      ? { kind: 'loaded', correlationId, tracking }
      : { kind: 'unknown', correlationId };
  }
  if (answer.status === 403) return { kind: 'forbidden', correlationId };
  if (answer.status === 404) return { kind: 'not-found', correlationId };
  return { kind: 'unknown', correlationId };
}

/**
 * GET /api/v1/claims/{id}/tracking-events, no body and no query (D14). Never throws: an abort by
 * the caller and a network failure are `unknown` (the caller ignores answers after an abort), and
 * a failure after an owner change is `replaced`.
 */
export async function loadClaimTracking(
  owner: SessionOwner | null,
  claimId: string,
  signal: AbortSignal
): Promise<TrackingOutcome> {
  const fallback = clientRequestId();
  const since = ownerEpoch();
  try {
    const answer = await sessionRequest(
      owner,
      `/api/v1/claims/${encodeURIComponent(claimId)}/tracking-events`,
      { method: 'GET', signal }
    );
    return trackingOutcomeOf(answer, claimId, fallback);
  } catch {
    if (!stillOwns(owner, since)) return { kind: 'replaced', correlationId: fallback };
    return { kind: 'unknown', correlationId: fallback };
  }
}

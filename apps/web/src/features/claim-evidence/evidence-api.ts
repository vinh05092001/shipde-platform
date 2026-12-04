import { clientRequestId } from '../claim-policies/claim-policies-api';
import {
  ownerEpoch,
  sessionRequest,
  stillOwns,
  type SessionAnswer,
  type SessionOwner,
} from '../claim-policies/session-request';
import { correlationOf } from '../claim-tracking/tracking-api';
import { decodeEvidence, type DecodedEvidence } from './evidence-decode';

/**
 * Every outcome of one evidence read (D13). `loaded` shows the section; `forbidden` and
 * `not-found` lock it; `session` signs out; `replaced` is a session another tab replaced;
 * `unknown` (any other answer, a network error, an off-contract 200) offers the same read again.
 */
export type EvidenceKind =
  | 'loaded'
  | 'forbidden'
  | 'not-found'
  | 'session'
  | 'replaced'
  | 'unknown';

export interface EvidenceOutcome {
  kind: EvidenceKind;
  correlationId: string;
  evidence?: DecodedEvidence;
}

/** The outcome of one answer for the claim `claimId` (D13). Never reads `error.message`. */
export function evidenceOutcomeOf(
  answer: SessionAnswer,
  claimId: string,
  fallback: string
): EvidenceOutcome {
  const correlationId = correlationOf(answer, fallback);
  if (answer.outcome === 'replaced') return { kind: 'replaced', correlationId };
  if (answer.outcome === 'expired') return { kind: 'session', correlationId };
  if (answer.status === 200) {
    const evidence = decodeEvidence(answer.body, claimId);
    return evidence
      ? { kind: 'loaded', correlationId, evidence }
      : { kind: 'unknown', correlationId };
  }
  if (answer.status === 403) return { kind: 'forbidden', correlationId };
  if (answer.status === 404) return { kind: 'not-found', correlationId };
  return { kind: 'unknown', correlationId };
}

/**
 * GET /api/v1/claims/{id}/evidence, no body and no query (D11). Never throws: an abort by the
 * caller and a network failure are `unknown` (the caller ignores answers after an abort), and a
 * failure after an owner change is `replaced`.
 */
export async function loadClaimEvidence(
  owner: SessionOwner | null,
  claimId: string,
  signal: AbortSignal
): Promise<EvidenceOutcome> {
  const fallback = clientRequestId();
  const since = ownerEpoch();
  try {
    const answer = await sessionRequest(
      owner,
      `/api/v1/claims/${encodeURIComponent(claimId)}/evidence`,
      { method: 'GET', signal }
    );
    return evidenceOutcomeOf(answer, claimId, fallback);
  } catch {
    if (!stillOwns(owner, since)) return { kind: 'replaced', correlationId: fallback };
    return { kind: 'unknown', correlationId: fallback };
  }
}

import type { CarrierStatementValidation } from '@shipde/contracts';
import { clientRequestId, isObject } from '../claim-policies/claim-policies-api';
import {
  ownerEpoch,
  type SessionAnswer,
  type SessionOwner,
  sessionRequest,
  stillOwns,
} from '../claim-policies/session-request';
import { decodeValidation } from './validation-decode';

/**
 * Every outcome of one validation read (D17). `loaded` shows the report; `forbidden` and
 * `not-found` lock the panel; `session` asks to sign in again; `replaced` is a session another tab
 * replaced; `unknown` (any other answer, a network error, an off-contract 200) offers the read again.
 */
export type ValidationKind =
  | 'loaded'
  | 'forbidden'
  | 'not-found'
  | 'session'
  | 'replaced'
  | 'unknown';

export interface ValidationOutcome {
  kind: ValidationKind;
  correlationId: string;
  report?: CarrierStatementValidation;
}

/** Body `meta.correlation_id`, else the `x-correlation-id` header, else the client's own (D17). */
function correlationOf(answer: SessionAnswer, fallback: string): string {
  const meta = isObject(answer.body) && isObject(answer.body.meta) ? answer.body.meta : null;
  const id = meta?.correlation_id;
  if (typeof id === 'string' && id.trim() !== '') return id;
  return answer.headerCorrelation || fallback;
}

/** The outcome of one answer for import `importId` (D15, D17). Never reads `error.message`. */
export function validationOutcomeOf(
  answer: SessionAnswer,
  importId: string,
  fallback: string
): ValidationOutcome {
  const correlationId = correlationOf(answer, fallback);
  if (answer.outcome === 'replaced') return { kind: 'replaced', correlationId };
  if (answer.outcome === 'expired') return { kind: 'session', correlationId };
  if (answer.status === 200) {
    const report = decodeValidation(answer.body, importId);
    return report ? { kind: 'loaded', correlationId, report } : { kind: 'unknown', correlationId };
  }
  if (answer.status === 403) return { kind: 'forbidden', correlationId };
  if (answer.status === 404) return { kind: 'not-found', correlationId };
  return { kind: 'unknown', correlationId };
}

/**
 * GET /api/v1/carrier-statements/imports/{id}/validation, no body and no query (D14). Never throws:
 * an abort by the caller and a network failure are `unknown` (the caller ignores answers after an
 * abort), and a failure after an owner change is `replaced`.
 */
export async function loadValidation(
  owner: SessionOwner | null,
  importId: string,
  signal: AbortSignal
): Promise<ValidationOutcome> {
  const fallback = clientRequestId();
  const since = ownerEpoch();
  try {
    const answer = await sessionRequest(
      owner,
      `/api/v1/carrier-statements/imports/${encodeURIComponent(importId)}/validation`,
      { method: 'GET', signal }
    );
    return validationOutcomeOf(answer, importId, fallback);
  } catch {
    if (!stillOwns(owner, since)) return { kind: 'replaced', correlationId: fallback };
    return { kind: 'unknown', correlationId: fallback };
  }
}

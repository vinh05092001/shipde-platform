import { clientRequestId, isObject } from '../claim-policies/claim-policies-api';
import {
  ownerEpoch,
  type SessionAnswer,
  type SessionOwner,
  sessionRequest,
  stillOwns,
} from '../claim-policies/session-request';
import { fieldCodes } from './statement-upload-api';
import {
  type DecodeValidationIssuesExpectation,
  decodeValidationIssues,
  isValidationCode,
  isValidationField,
  isValidationSeverity,
  VALIDATION_CURSOR_RE,
  type ValidationIssueFilter,
  type ValidationIssuesPage,
} from './validation-issues-decode';

/** Default page size for SCR-IMPORT-01 validation issue lines (OpenAPI limit: 1..100). */
export const VALIDATION_ISSUES_PAGE_LIMIT = 20;

/**
 * Every outcome of one paged issue-lines read (FEAT-IMP-02 Slice B2, D20).
 * - `loaded`: closed, coherent page matching import, filters and cursor position.
 * - `stale-cursor`: 400 with `cursor:INVALID_CURSOR` -> offer restart from page 1.
 * - `forbidden` / `not-found`: lock the issue-lines section (no retry).
 * - `session`: 401 for the stored session -> sign-in action clearing auth.
 * - `replaced`: another tab replaced the session -> ask to reload page; never signs out.
 * - `unknown`: any other failure, network loss, or off-contract 200 -> safe retry (GET writes nothing).
 */
export type ValidationIssuesKind =
  | 'loaded'
  | 'stale-cursor'
  | 'forbidden'
  | 'not-found'
  | 'session'
  | 'replaced'
  | 'unknown';

export interface ValidationIssuesOutcome {
  readonly kind: ValidationIssuesKind;
  readonly correlationId: string;
  readonly page?: ValidationIssuesPage;
}

export interface ValidationIssuesRequestParams {
  readonly importId: string;
  readonly filter: ValidationIssueFilter;
  readonly limit?: number;
  readonly cursor?: string | null;
  readonly afterRow?: number;
}

/** Body `meta.correlation_id`, else `x-correlation-id` header, else client fallback UUID. */
function correlationOf(answer: SessionAnswer, fallback: string): string {
  const meta = isObject(answer.body) && isObject(answer.body.meta) ? answer.body.meta : null;
  const id = meta?.correlation_id;
  if (typeof id === 'string' && id.trim() !== '') return id;
  return answer.headerCorrelation || fallback;
}

/**
 * Builds `GET /api/v1/carrier-statements/imports/{id}/validation/issues?...`.
 * Only closed enum values (`severity`, `field`, `code`), bounded `limit` (1..100), and opaque
 * `cursor` tokens are ever serialized — shipment, waybill or payer data can never enter the URL.
 */
export function buildValidationIssuesPath(params: ValidationIssuesRequestParams): string {
  const rawLimit = params.limit ?? VALIDATION_ISSUES_PAGE_LIMIT;
  const limit =
    Number.isSafeInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 100
      ? rawLimit
      : VALIDATION_ISSUES_PAGE_LIMIT;

  const query = new URLSearchParams();
  if (params.filter.severity !== null && isValidationSeverity(params.filter.severity)) {
    query.set('severity', params.filter.severity);
  }
  if (params.filter.field !== null && isValidationField(params.filter.field)) {
    query.set('field', params.filter.field);
  }
  if (params.filter.code !== null && isValidationCode(params.filter.code)) {
    query.set('code', params.filter.code);
  }
  query.set('limit', String(limit));
  if (params.cursor && VALIDATION_CURSOR_RE.test(params.cursor)) {
    query.set('cursor', params.cursor);
  }

  return `/api/v1/carrier-statements/imports/${encodeURIComponent(params.importId)}/validation/issues?${query.toString()}`;
}

/** Pure outcome mapper for one issue-lines response. Never reads `error.message`. */
export function validationIssuesOutcomeOf(
  answer: SessionAnswer,
  expected: DecodeValidationIssuesExpectation,
  fallback: string
): ValidationIssuesOutcome {
  const correlationId = correlationOf(answer, fallback);
  if (answer.outcome === 'replaced') return { kind: 'replaced', correlationId };
  if (answer.outcome === 'expired') return { kind: 'session', correlationId };
  if (answer.status === 200) {
    const page = decodeValidationIssues(answer.body, expected);
    return page ? { kind: 'loaded', correlationId, page } : { kind: 'unknown', correlationId };
  }
  if (answer.status === 400) {
    const fields = fieldCodes(answer.body);
    return fields.includes('cursor:INVALID_CURSOR')
      ? { kind: 'stale-cursor', correlationId }
      : { kind: 'unknown', correlationId };
  }
  if (answer.status === 403) return { kind: 'forbidden', correlationId };
  if (answer.status === 404) return { kind: 'not-found', correlationId };
  return { kind: 'unknown', correlationId };
}

/**
 * Session-bound `GET /api/v1/carrier-statements/imports/{id}/validation/issues`, no body,
 * `cache: no-store`. Never throws; aborts are ignored by the caller via `signal.aborted`.
 */
export async function loadValidationIssues(
  owner: SessionOwner | null,
  params: ValidationIssuesRequestParams,
  signal: AbortSignal
): Promise<ValidationIssuesOutcome> {
  const fallback = clientRequestId();
  const since = ownerEpoch();
  const rawLimit = params.limit ?? VALIDATION_ISSUES_PAGE_LIMIT;
  const limit =
    Number.isSafeInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 100
      ? rawLimit
      : VALIDATION_ISSUES_PAGE_LIMIT;
  const path = buildValidationIssuesPath({ ...params, limit });

  try {
    const answer = await sessionRequest(owner, path, { method: 'GET', signal });
    return validationIssuesOutcomeOf(
      answer,
      {
        importId: params.importId,
        filter: params.filter,
        limit,
        afterRow: params.afterRow,
      },
      fallback
    );
  } catch {
    if (!stillOwns(owner, since)) return { kind: 'replaced', correlationId: fallback };
    return { kind: 'unknown', correlationId: fallback };
  }
}

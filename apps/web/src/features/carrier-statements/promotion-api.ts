import type { CarrierStatementPromotion, SettlementPeriod } from '@shipde/contracts';
import { clientRequestId } from '../claim-policies/claim-policies-api';
import {
  ownerEpoch,
  type SessionAnswer,
  type SessionOwner,
  sessionRequest,
  stillOwns,
} from '../claim-policies/session-request';
import {
  decodeAccountPeriodsResponse,
  decodePromotionResponse,
  type ExpectedPromotionIdentity,
} from './promotion-decode';
import { fieldCodes, isObject } from './statement-upload-api';

export const PERIOD_LIST_PAGE_SIZE = 200;
const SAFE_CORRELATION = /^[A-Za-z0-9._:-]{1,128}$/;

export type PeriodListOutcome =
  | {
      readonly kind: 'loaded';
      readonly periods: readonly SettlementPeriod[];
      readonly page: number;
      readonly hasMore: boolean;
      readonly correlationId: string;
    }
  | { readonly kind: 'session'; readonly correlationId: string }
  | { readonly kind: 'replaced'; readonly correlationId: string }
  | { readonly kind: 'forbidden'; readonly correlationId: string }
  | { readonly kind: 'invalid'; readonly correlationId: string }
  | { readonly kind: 'unknown'; readonly correlationId: string };

export const DEFINITE_CONFLICT_CODES = [
  'PERIOD_CLOSED',
  'ALREADY_PROMOTED',
  'IMPORT_NOT_STAGED',
  'REVISION_SUPERSEDED',
  'BATCH_EXISTS',
  'BATCH_IN_OTHER_PERIOD',
  'BATCH_NET_NEGATIVE',
] as const;

export type PromotionConflictCode = (typeof DEFINITE_CONFLICT_CODES)[number];

export type PromotionOutcome =
  | {
      readonly kind: 'promoted';
      readonly replay: boolean;
      readonly data: CarrierStatementPromotion;
      readonly correlationId: string;
    }
  | {
      readonly kind: 'conflict';
      readonly conflictCode: PromotionConflictCode;
      readonly correlationId: string;
    }
  | {
      readonly kind: 'invalid';
      readonly fields: readonly string[];
      readonly correlationId: string;
    }
  | { readonly kind: 'session'; readonly correlationId: string }
  | { readonly kind: 'replaced'; readonly correlationId: string }
  | { readonly kind: 'forbidden'; readonly correlationId: string }
  | { readonly kind: 'not-found'; readonly correlationId: string }
  | { readonly kind: 'too-large'; readonly correlationId: string }
  | { readonly kind: 'identity-mismatch'; readonly correlationId: string }
  | { readonly kind: 'unknown'; readonly correlationId: string };

function correlationOf(answer: SessionAnswer, fallback: string): string {
  const meta = isObject(answer.body) && isObject(answer.body.meta) ? answer.body.meta : null;
  const bodyId = typeof meta?.correlation_id === 'string' ? meta.correlation_id : null;
  if (bodyId && SAFE_CORRELATION.test(bodyId)) return bodyId;
  if (answer.headerCorrelation && SAFE_CORRELATION.test(answer.headerCorrelation)) {
    return answer.headerCorrelation;
  }
  return fallback;
}

function errorCodeOf(body: unknown): string | null {
  const err = isObject(body) && isObject(body.error) ? body.error : null;
  return typeof err?.code === 'string' ? err.code : null;
}

function isDefiniteConflictCode(code: string | null): code is PromotionConflictCode {
  return code !== null && (DEFINITE_CONFLICT_CODES as readonly string[]).includes(code);
}

/**
 * FEAT-IMP-04 Slice B3 (D40): GET /api/v1/audit-periods?carrier_account_id=...&page=...&page_size=200.
 * Requires reconciliation:run_review_audit; 403 does not block manual UUID promotion for actors who
 * hold reconciliation:import_settlement_bank without reconciliation:run_review_audit.
 */
export async function loadAccountPeriods(
  owner: SessionOwner | null,
  carrierAccountId: string,
  page: number,
  signal: AbortSignal
): Promise<PeriodListOutcome> {
  const fallback = clientRequestId();
  const since = ownerEpoch();
  const accountLower = carrierAccountId.toLowerCase();
  const params = new URLSearchParams({
    carrier_account_id: accountLower,
    page: String(page),
    page_size: String(PERIOD_LIST_PAGE_SIZE),
  });
  let answer: SessionAnswer;
  try {
    answer = await sessionRequest(owner, `/api/v1/audit-periods?${params.toString()}`, {
      method: 'GET',
      signal,
    });
  } catch {
    if (!stillOwns(owner, since)) return { kind: 'replaced', correlationId: fallback };
    return { kind: 'unknown', correlationId: fallback };
  }
  const correlationId = correlationOf(answer, fallback);
  if (answer.outcome === 'replaced') return { kind: 'replaced', correlationId };
  if (answer.outcome === 'expired') return { kind: 'session', correlationId };
  if (answer.status === 403) return { kind: 'forbidden', correlationId };
  if (answer.status === 400 || answer.status === 413) return { kind: 'invalid', correlationId };
  if (answer.status !== 200) return { kind: 'unknown', correlationId };
  const periods = decodeAccountPeriodsResponse(answer.body, {
    carrierAccountId: accountLower,
    page,
    pageSize: PERIOD_LIST_PAGE_SIZE,
  });
  if (!periods) return { kind: 'unknown', correlationId };
  return {
    kind: 'loaded',
    periods,
    page,
    hasMore: periods.length === PERIOD_LIST_PAGE_SIZE,
    correlationId,
  };
}

/**
 * FEAT-IMP-04 Slice B3 (D41–D43): POST /api/v1/carrier-statements/imports/{id}/promotion.
 * Sends exactly `{ period_id }` once with no automatic retry. Validates closed response shape and
 * exact `(import_id, revision, period_id)` identity before accepting 201 (new) or 200 (replay).
 */
export async function promoteStatement(
  owner: SessionOwner | null,
  target: ExpectedPromotionIdentity,
  signal: AbortSignal
): Promise<PromotionOutcome> {
  const fallback = clientRequestId();
  const since = ownerEpoch();
  const importIdLower = target.importId.toLowerCase();
  const periodIdLower = target.periodId.toLowerCase();
  let answer: SessionAnswer;
  try {
    answer = await sessionRequest(
      owner,
      `/api/v1/carrier-statements/imports/${encodeURIComponent(importIdLower)}/promotion`,
      {
        method: 'POST',
        body: JSON.stringify({ period_id: periodIdLower }),
        signal,
      }
    );
  } catch {
    if (!stillOwns(owner, since)) return { kind: 'replaced', correlationId: fallback };
    return { kind: 'unknown', correlationId: fallback };
  }
  const correlationId = correlationOf(answer, fallback);
  if (answer.outcome === 'replaced') return { kind: 'replaced', correlationId };
  if (answer.outcome === 'expired') return { kind: 'session', correlationId };
  if (answer.status === 403) return { kind: 'forbidden', correlationId };
  if (answer.status === 404) return { kind: 'not-found', correlationId };
  if (answer.status === 413) return { kind: 'too-large', correlationId };
  if (answer.status === 400) {
    return { kind: 'invalid', fields: fieldCodes(answer.body), correlationId };
  }
  if (answer.status === 409) {
    const code = errorCodeOf(answer.body);
    if (isDefiniteConflictCode(code)) {
      return { kind: 'conflict', conflictCode: code, correlationId };
    }
    return { kind: 'unknown', correlationId };
  }
  if (answer.status !== 200 && answer.status !== 201) {
    return { kind: 'unknown', correlationId };
  }
  const decoded = decodePromotionResponse(answer.body, {
    importId: importIdLower,
    revision: target.revision,
    periodId: periodIdLower,
  });
  if (decoded.kind === 'identity-mismatch') {
    return { kind: 'identity-mismatch', correlationId };
  }
  if (decoded.kind === 'off-contract') {
    return { kind: 'unknown', correlationId };
  }
  return {
    kind: 'promoted',
    replay: answer.status === 200,
    data: decoded.data,
    correlationId,
  };
}

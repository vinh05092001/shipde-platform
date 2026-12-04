import type { SettlementPolicy } from '@shipde/contracts';
import {
  clientRequestId,
  isDate,
  isObject,
  isTimestamp,
  isUuid,
  kindForStatus,
  type FailureKind,
} from '@/features/claim-policies/claim-policies-api';
import {
  sessionRequest,
  type SessionAnswer,
  type SessionOwner,
} from '@/features/claim-policies/session-request';

export const PAGE_SIZE = 50;
const LIST = '/api/v1/policies/settlement';
const STATUSES = ['DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED'];

/** Fixed Vietnamese text per kind: server messages are never shown (D15). */
const MESSAGES: Record<FailureKind, string> = {
  session: 'Phiên đăng nhập không còn hiệu lực.',
  replaced: 'Phiên này đã được thay bằng một lần đăng nhập khác.',
  forbidden: 'Vai trò của bạn chưa được cấp quyền xem biểu giá và chính sách hợp đồng.',
  validation: 'Yêu cầu không hợp lệ. Hãy tải lại trang.',
  unavailable: 'Chưa tải được chính sách đối soát. Dữ liệu không thay đổi.',
};

export class SettlementPolicyApiError extends Error {
  constructor(
    readonly kind: FailureKind,
    readonly correlationId: string
  ) {
    super(MESSAGES[kind]);
    this.name = 'SettlementPolicyApiError';
  }
}

/** The published `SettlementPolicy` is closed (`additionalProperties: false`). */
const POLICY_KEYS = `id carrier_account_id version status eligibility_days_after_delivery
  batch_weekdays batch_cutoff_time transfer_lag_business_days holidays source_reference
  effective_from effective_to created_by created_at submitted_by submitted_at reviewed_by
  reviewed_at review_note`.split(/\s+/);
const isInt = (v: unknown, min: number, max: number) =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const isSet = (v: unknown, max: number, item: (x: unknown) => boolean) =>
  Array.isArray(v) && v.length <= max && new Set(v).size === v.length && v.every(item);
const nullOr = (v: unknown, check: (x: unknown) => boolean) => v === null || check(v);
const CUTOFF = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/** The stored shape (D3): weekdays 1-7, cutoff HH:MM, at most 60 distinct holidays. */
export function isSettlementPolicy(v: unknown): v is SettlementPolicy {
  if (!isObject(v)) return false;
  const keys = Object.keys(v);
  if (keys.length !== POLICY_KEYS.length || !POLICY_KEYS.every((k) => Object.hasOwn(v, k)))
    return false;
  return (
    isUuid(v.id) &&
    isUuid(v.carrier_account_id) &&
    isInt(v.version, 1, Number.MAX_SAFE_INTEGER) &&
    STATUSES.includes(v.status as string) &&
    isInt(v.eligibility_days_after_delivery, 0, 90) &&
    isSet(v.batch_weekdays, 7, (d) => isInt(d, 1, 7)) &&
    (v.batch_weekdays as unknown[]).length >= 1 &&
    typeof v.batch_cutoff_time === 'string' &&
    CUTOFF.test(v.batch_cutoff_time) &&
    isInt(v.transfer_lag_business_days, 0, 30) &&
    isSet(v.holidays, 60, isDate) &&
    typeof v.source_reference === 'string' &&
    isDate(v.effective_from) &&
    nullOr(v.effective_to, isDate) &&
    isUuid(v.created_by) &&
    isTimestamp(v.created_at) &&
    nullOr(v.submitted_by, isUuid) &&
    nullOr(v.submitted_at, isTimestamp) &&
    nullOr(v.reviewed_by, isUuid) &&
    nullOr(v.reviewed_at, isTimestamp) &&
    nullOr(v.review_note, (n) => typeof n === 'string')
  );
}

/** Strict decode of SettlementPolicyListResponse; any other shape is a failure, never partial data. */
export function decodeListBody(body: unknown, page: number): SettlementPolicy[] | null {
  if (!isObject(body) || !isObject(body.meta) || !Array.isArray(body.data)) return null;
  const { correlation_id: correlation, page: answered, page_size: size } = body.meta;
  if (typeof correlation !== 'string' || correlation === '') return null;
  if (answered !== page || size !== PAGE_SIZE) return null;
  return body.data.every(isSettlementPolicy) ? (body.data as SettlementPolicy[]) : null;
}

/** The body's meta correlation id, else the header's, else a client id for support. */
export function correlationOf(answer: Pick<SessionAnswer, 'body' | 'headerCorrelation'>) {
  const { body } = answer;
  const meta = isObject(body) && isObject(body.meta) ? body.meta.correlation_id : null;
  if (typeof meta === 'string' && meta !== '') return meta;
  return answer.headerCorrelation || clientRequestId();
}

export interface SettlementPolicyPage {
  items: SettlementPolicy[];
  page: number;
  correlationId: string;
}

export async function fetchSettlementPolicies(
  owner: SessionOwner | null,
  page: number,
  signal: AbortSignal,
  /** B2 filter (D19): a carrier account id known to the screen, or null for all. */
  account: string | null = null
): Promise<SettlementPolicyPage> {
  const query = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) });
  if (account) query.set('carrier_account_id', account);
  let answer: SessionAnswer;
  try {
    answer = await sessionRequest(owner, `${LIST}?${query}`, { signal });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new SettlementPolicyApiError('unavailable', clientRequestId());
  }
  const correlationId = correlationOf(answer);
  if (answer.outcome === 'replaced') throw new SettlementPolicyApiError('replaced', correlationId);
  if (answer.outcome === 'expired') throw new SettlementPolicyApiError('session', correlationId);
  const { status } = answer;
  if (status === null || status < 200 || status > 299)
    throw new SettlementPolicyApiError(kindForStatus(status ?? 0), correlationId);
  const items = decodeListBody(answer.body, page);
  if (!items) throw new SettlementPolicyApiError('unavailable', correlationId);
  return { items, page, correlationId };
}

export type ReviewAction = 'submit' | 'approve' | 'reject';

/** POST /policies/settlement/{id}/{action}; reject carries `{ reason }`, the others `{}`. */
export async function postReview(
  owner: SessionOwner | null,
  id: string,
  action: ReviewAction,
  reason: string | null,
  signal: AbortSignal
): Promise<SessionAnswer | null> {
  const body = JSON.stringify(action === 'reject' ? { reason } : {});
  const path = `${LIST}/${encodeURIComponent(id)}/${action}`;
  try {
    return await sessionRequest(owner, path, { method: 'POST', body, signal });
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  }
}

/** POST /policies/settlement with the checked body (D20); null when no answer arrived. */
export async function postDraft(
  owner: SessionOwner | null,
  body: object,
  signal: AbortSignal
): Promise<SessionAnswer | null> {
  try {
    return await sessionRequest(owner, LIST, {
      method: 'POST',
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  }
}

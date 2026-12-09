import type { ClaimPolicy } from '@shipde/contracts';
import { sessionRequest, type SessionOwner } from './session-request';

export const CARRIERS = ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'] as const;
export const CATEGORIES = ['LOST', 'DAMAGED', 'FEE', 'COD'] as const;
const STATUSES = ['DRAFT', 'PENDING_REVIEW', 'APPROVED', 'REJECTED'] as const;
export const TRIGGERS = [
  'PICKED_UP',
  'DELIVERED',
  'RETURN_RECEIVED',
  'STATEMENT_RECEIVED',
] as const;
export const EVIDENCE = [
  'PACKING_PHOTO',
  'PACKING_VIDEO',
  'INVOICE',
  'DELIVERY_PROOF',
  'RETURN_RECEIPT_PHOTO',
  'CARRIER_STATEMENT',
  'CORRESPONDENCE',
] as const;
export const PAGE_SIZE = 50;

export interface ClaimPolicyFilters {
  carrier: '' | ClaimPolicy['carrier_code'];
  category: '' | ClaimPolicy['claim_category'];
}

/** The URL parameters that keep the list filters (the API's own names). */
const FILTER_PARAMS = { carrier: 'carrier_code', category: 'claim_category' } as const;

/** The list filters from a page URL: unknown carriers or categories fall back to "all". */
export function filtersFromSearch(search: string): ClaimPolicyFilters {
  const params = new URLSearchParams(search);
  const carrier = params.get(FILTER_PARAMS.carrier);
  const category = params.get(FILTER_PARAMS.category);
  return {
    carrier: (CARRIERS as readonly string[]).includes(carrier ?? '')
      ? (carrier as ClaimPolicyFilters['carrier'])
      : '',
    category: (CATEGORIES as readonly string[]).includes(category ?? '')
      ? (category as ClaimPolicyFilters['category'])
      : '',
  };
}

/** `search` with the filters set (empty ones removed) and every other parameter kept. */
export function filterSearch(filters: ClaimPolicyFilters, search = ''): URLSearchParams {
  const params = new URLSearchParams(search);
  for (const key of Object.keys(FILTER_PARAMS) as (keyof ClaimPolicyFilters)[]) {
    if (filters[key]) params.set(FILTER_PARAMS[key], filters[key]);
    else params.delete(FILTER_PARAMS[key]);
  }
  return params;
}

/** `session` is a 401 for the stored token; `replaced` means another tab signed in (D22). */
export type FailureKind = 'session' | 'replaced' | 'forbidden' | 'validation' | 'unavailable';

/** Fixed Vietnamese text per kind: server messages are never shown (D2). */
const MESSAGES: Record<FailureKind, string> = {
  session: 'Phiên đăng nhập không còn hiệu lực.',
  replaced: 'Phiên này đã được thay bằng một lần đăng nhập khác.',
  forbidden: 'Vai trò của bạn chưa được cấp quyền xem biểu giá và chính sách hợp đồng.',
  validation: 'Bộ lọc không hợp lệ. Hãy xoá bộ lọc rồi tải lại.',
  unavailable: 'Chưa tải được chính sách khiếu nại. Dữ liệu không thay đổi.',
};

export class ClaimPolicyApiError extends Error {
  constructor(
    readonly kind: FailureKind,
    readonly correlationId: string
  ) {
    super(MESSAGES[kind]);
    this.name = 'ClaimPolicyApiError';
  }
}

export interface ClaimPolicyPage {
  items: ClaimPolicy[];
  page: number;
  correlationId: string;
}

/** A client request id for support when neither the body nor the header carries one. */
export function clientRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const oneOf = (list: readonly string[], v: unknown) => typeof v === 'string' && list.includes(v);
const isInt = (v: unknown, min: number, max: number) =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown) => typeof v === 'string' && UUID.test(v);
/** A real calendar day in `YYYY-MM-DD` form: 2026-02-30 fails the round trip (D14). */
export function isDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const day = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().slice(0, 10) === v;
}
/**
 * RFC 3339 `date-time`: `T`/`Z` in either case, any fraction length, `Z` or a ±hh:mm offset.
 * Seconds run 00-60 because §5.7 allows a leap second (`23:59:60Z`).
 */
const TIMESTAMP =
  /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:(?:[0-5]\d|60)(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;
/** A full RFC 3339 date-time on a real calendar day. */
export function isTimestamp(v: unknown) {
  const match = typeof v === 'string' ? TIMESTAMP.exec(v) : null;
  return match !== null && isDate(match[1]);
}
/** The published `ClaimPolicy` is closed (`additionalProperties: false`). */
const POLICY_KEYS = [
  'id',
  'carrier_code',
  'claim_category',
  'version',
  'status',
  'trigger_event',
  'deadline_days',
  'evidence_requirements',
  'source_reference',
  'effective_from',
  'effective_to',
  'created_by',
  'created_at',
  'submitted_by',
  'submitted_at',
  'reviewed_by',
  'reviewed_at',
  'review_note',
] as const;
/** `review_note` is `maxLength: 500`; JSON Schema counts code points, not UTF-16 units. */
const REVIEW_NOTE_MAX = 500;
const isNote = (v: unknown) => typeof v === 'string' && [...v].length <= REVIEW_NOTE_MAX;

function isEvidenceList(v: unknown) {
  return (
    Array.isArray(v) &&
    v.length >= 1 &&
    v.length <= EVIDENCE.length &&
    new Set(v).size === v.length &&
    v.every((code) => oneOf(EVIDENCE, code))
  );
}

export function isClaimPolicy(v: unknown): v is ClaimPolicy {
  if (!isObject(v)) return false;
  const keys = Object.keys(v);
  if (keys.length !== POLICY_KEYS.length || !POLICY_KEYS.every((k) => Object.hasOwn(v, k)))
    return false;
  return (
    isUuid(v.id) &&
    oneOf(CARRIERS, v.carrier_code) &&
    oneOf(CATEGORIES, v.claim_category) &&
    isInt(v.version, 1, Number.MAX_SAFE_INTEGER) &&
    oneOf(STATUSES, v.status) &&
    oneOf(TRIGGERS, v.trigger_event) &&
    isInt(v.deadline_days, 1, 365) &&
    isEvidenceList(v.evidence_requirements) &&
    typeof v.source_reference === 'string' &&
    isDate(v.effective_from) &&
    (v.effective_to === null || isDate(v.effective_to)) &&
    isUuid(v.created_by) &&
    isTimestamp(v.created_at) &&
    (v.submitted_by === null || isUuid(v.submitted_by)) &&
    (v.submitted_at === null || isTimestamp(v.submitted_at)) &&
    (v.reviewed_by === null || isUuid(v.reviewed_by)) &&
    (v.reviewed_at === null || isTimestamp(v.reviewed_at)) &&
    (v.review_note === null || isNote(v.review_note))
  );
}

/** Strict decode of ClaimPolicyListResponse; any other shape is a failure, never partial data. */
export function decodeListBody(body: unknown, page: number): ClaimPolicy[] | null {
  if (!isObject(body) || !isObject(body.meta) || !Array.isArray(body.data)) return null;
  const { correlation_id: correlation, page: answered, page_size: size } = body.meta;
  if (typeof correlation !== 'string' || correlation === '') return null;
  if (answered !== page || size !== PAGE_SIZE) return null;
  return body.data.every(isClaimPolicy) ? (body.data as ClaimPolicy[]) : null;
}

export function kindForStatus(status: number): FailureKind {
  if (status === 401) return 'session';
  if (status === 403) return 'forbidden';
  if (status === 400) return 'validation';
  return 'unavailable';
}

export async function fetchClaimPolicies(
  owner: SessionOwner | null,
  filters: ClaimPolicyFilters,
  page: number,
  signal: AbortSignal
): Promise<ClaimPolicyPage> {
  const query = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) });
  for (const [key, value] of filterSearch(filters)) query.set(key, value);
  let answer;
  try {
    answer = await sessionRequest(owner, `/api/v1/policies/claims?${query}`, { signal });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ClaimPolicyApiError('unavailable', clientRequestId());
  }
  const { body, status } = answer;
  const fromMeta =
    isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
      ? body.meta.correlation_id
      : null;
  const correlationId = fromMeta || answer.headerCorrelation || clientRequestId();
  if (answer.outcome === 'replaced') throw new ClaimPolicyApiError('replaced', correlationId);
  if (answer.outcome === 'expired') throw new ClaimPolicyApiError('session', correlationId);
  if (status === null || status < 200 || status > 299)
    throw new ClaimPolicyApiError(kindForStatus(status ?? 0), correlationId);
  const items = decodeListBody(body, page);
  if (!items) throw new ClaimPolicyApiError('unavailable', correlationId);
  return { items, page, correlationId };
}

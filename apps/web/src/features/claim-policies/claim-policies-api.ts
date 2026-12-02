import type { ClaimPolicy } from '@shipde/contracts';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const CARRIERS = ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'] as const;
export const CATEGORIES = ['LOST', 'DAMAGED', 'FEE', 'COD'] as const;
const TRIGGERS = ['PICKED_UP', 'DELIVERED', 'RETURN_RECEIVED', 'STATEMENT_RECEIVED'] as const;
const EVIDENCE = [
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

export type FailureKind = 'session' | 'forbidden' | 'validation' | 'unavailable';

/** Fixed Vietnamese text per kind: server messages are never shown (D2). */
const MESSAGES: Record<FailureKind, string> = {
  session: 'Phiên đăng nhập không còn hiệu lực.',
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

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const oneOf = (list: readonly string[], v: unknown) => typeof v === 'string' && list.includes(v);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isInt = (v: unknown, min: number, max: number) =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

export function isClaimPolicy(v: unknown): v is ClaimPolicy {
  if (!isObject(v)) return false;
  const evidence = v.evidence_requirements;
  return (
    typeof v.id === 'string' &&
    oneOf(CARRIERS, v.carrier_code) &&
    oneOf(CATEGORIES, v.claim_category) &&
    isInt(v.version, 1, Number.MAX_SAFE_INTEGER) &&
    v.status === 'DRAFT' &&
    oneOf(TRIGGERS, v.trigger_event) &&
    isInt(v.deadline_days, 1, 365) &&
    Array.isArray(evidence) &&
    evidence.length > 0 &&
    evidence.every((code) => oneOf(EVIDENCE, code)) &&
    typeof v.source_reference === 'string' &&
    typeof v.effective_from === 'string' &&
    DATE.test(v.effective_from) &&
    (v.effective_to === null ||
      (typeof v.effective_to === 'string' && DATE.test(v.effective_to))) &&
    typeof v.created_by === 'string' &&
    typeof v.created_at === 'string'
  );
}

/** Strict decode of ClaimPolicyListResponse; any other shape is a failure, never partial data. */
export function decodeListBody(body: unknown, page: number): ClaimPolicy[] | null {
  if (!isObject(body) || !isObject(body.meta) || !Array.isArray(body.data)) return null;
  if (body.meta.page !== page || body.meta.page_size !== PAGE_SIZE) return null;
  return body.data.every(isClaimPolicy) ? (body.data as ClaimPolicy[]) : null;
}

export function kindForStatus(status: number): FailureKind {
  if (status === 401) return 'session';
  if (status === 403) return 'forbidden';
  if (status === 400) return 'validation';
  return 'unavailable';
}

export async function fetchClaimPolicies(
  token: string,
  filters: ClaimPolicyFilters,
  page: number,
  signal: AbortSignal
): Promise<ClaimPolicyPage> {
  const query = new URLSearchParams({ page: String(page), page_size: String(PAGE_SIZE) });
  if (filters.carrier) query.set('carrier_code', filters.carrier);
  if (filters.category) query.set('claim_category', filters.category);
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/policies/claims?${query}`, {
      cache: 'no-store',
      signal,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ClaimPolicyApiError('unavailable', clientRequestId());
  }
  const body: unknown = await response.json().catch(() => null);
  const fromMeta =
    isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
      ? body.meta.correlation_id
      : null;
  const correlationId = fromMeta || response.headers.get('x-correlation-id') || clientRequestId();
  if (!response.ok) throw new ClaimPolicyApiError(kindForStatus(response.status), correlationId);
  const items = decodeListBody(body, page);
  if (!items) throw new ClaimPolicyApiError('unavailable', correlationId);
  return { items, page, correlationId };
}

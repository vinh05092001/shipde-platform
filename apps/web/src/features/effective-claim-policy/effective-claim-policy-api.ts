import { sessionFetch as fetch } from '@/lib/session-transport';
import type { ClaimPolicy } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  CARRIERS,
  CATEGORIES,
  isClaimPolicy,
  isDate,
} from '@/features/claim-policies/claim-policies-api';
import { clientRequestId, closed, isObject } from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const EFFECTIVE_CLAIM_POLICY_PATH = '/api/v1/policies/claims/effective';

export type ClaimPolicyCarrier = ClaimPolicy['carrier_code'];
export type ClaimPolicyCategory = ClaimPolicy['claim_category'];

export interface EffectiveClaimPolicyQuery {
  carrierCode: ClaimPolicyCarrier;
  claimCategory: ClaimPolicyCategory;
  on?: string;
}

export interface EffectiveClaimPolicyResult {
  policy: ClaimPolicy;
  effectiveOn: string;
  correlationId: string;
}

export type EffectiveClaimPolicyFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'not-approved'
  | 'conflict'
  | 'validation'
  | 'invalid'
  | 'unavailable';

export class EffectiveClaimPolicyError extends Error {
  readonly kind: EffectiveClaimPolicyFailureKind;
  readonly correlationId: string | null;

  constructor(kind: EffectiveClaimPolicyFailureKind, correlationId: string | null) {
    super(effectiveClaimPolicyErrorMessage(kind));
    this.name = 'EffectiveClaimPolicyError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function effectiveClaimPolicyErrorMessage(kind: EffectiveClaimPolicyFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên làm việc đã hết hiệu lực. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Vai trò của bạn chưa được cấp quyền xem biểu giá và chính sách hợp đồng.';
    case 'not-approved':
      return 'Chưa có phiên bản chính sách khiếu nại ĐÃ DUYỆT nào có hiệu lực cho hãng, loại khiếu nại và ngày này.';
    case 'conflict':
      return 'Phát hiện nhiều hơn một phiên bản chính sách khiếu nại ĐÃ DUYỆT cùng phủ ngày này. Hệ thống không tự đoán chính sách.';
    case 'validation':
      return 'Tham số tra cứu chính sách khiếu nại hiệu lực chưa hợp lệ.';
    case 'invalid':
      return 'Dữ liệu chính sách khiếu nại hiệu lực trả về không đúng hợp đồng.';
    default:
      return 'Hệ thống tra cứu chính sách khiếu nại tạm thời không phản hồi. Vui lòng thử lại sau.';
  }
}

function isCarrierCode(value: string): value is ClaimPolicyCarrier {
  return (CARRIERS as readonly string[]).includes(value);
}

function isClaimCategory(value: string): value is ClaimPolicyCategory {
  return (CATEGORIES as readonly string[]).includes(value);
}

export function buildEffectiveClaimPolicyQuery(form: {
  carrierCode: string;
  claimCategory: string;
  on: string;
}): { query: EffectiveClaimPolicyQuery } | { error: string } {
  const carrierCode = form.carrierCode.trim();
  if (!isCarrierCode(carrierCode)) {
    return { error: 'Hãng vận chuyển phải thuộc danh mục hợp lệ (GHN, GHTK, Viettel Post, J&T).' };
  }
  const claimCategory = form.claimCategory.trim();
  if (!isClaimCategory(claimCategory)) {
    return {
      error: 'Loại khiếu nại phải thuộc danh mục hợp lệ (Thất lạc, Hư hỏng, Sai phí, Sai COD).',
    };
  }
  const on = form.on.trim();
  if (on !== '') {
    if (!isDate(on)) {
      return { error: 'Ngày kiểm tra hiệu lực phải là ngày lịch hợp lệ dạng YYYY-MM-DD.' };
    }
    return { query: { carrierCode, claimCategory, on } };
  }
  return { query: { carrierCode, claimCategory } };
}

export function decodeEffectiveClaimPolicyResponse(
  body: unknown,
  query: EffectiveClaimPolicyQuery
): EffectiveClaimPolicyResult | null {
  if (!isObject(body) || !closed(body, ['data', 'meta'])) return null;
  if (!isObject(body.meta) || !closed(body.meta, ['correlation_id', 'effective_on'])) return null;
  const correlationId = body.meta.correlation_id;
  const effectiveOn = body.meta.effective_on;
  if (typeof correlationId !== 'string' || correlationId.trim() === '') return null;
  if (!isDate(effectiveOn)) return null;
  if (query.on && effectiveOn !== query.on) return null;
  if (!isClaimPolicy(body.data)) return null;
  const policy = body.data;
  if (policy.status !== 'APPROVED') return null;
  if (policy.carrier_code !== query.carrierCode || policy.claim_category !== query.claimCategory) {
    return null;
  }
  if (policy.effective_from > effectiveOn) return null;
  if (policy.effective_to !== null && effectiveOn > policy.effective_to) return null;
  return { policy, effectiveOn, correlationId };
}

function readEnvelopeMeta(body: unknown): { correlationId: string | null; code: string | null } {
  if (!isObject(body)) return { correlationId: null, code: null };
  const correlationId =
    isObject(body.meta) &&
    typeof body.meta.correlation_id === 'string' &&
    body.meta.correlation_id.trim() !== ''
      ? body.meta.correlation_id
      : null;
  const code = isObject(body.error) && typeof body.error.code === 'string' ? body.error.code : null;
  return { correlationId, code };
}

export async function fetchEffectiveClaimPolicy(
  query: EffectiveClaimPolicyQuery,
  signal?: AbortSignal
): Promise<EffectiveClaimPolicyResult> {
  const token = storedSessionToken();
  if (!token) throw new EffectiveClaimPolicyError('session', null);

  const params = new URLSearchParams({
    carrier_code: query.carrierCode,
    claim_category: query.claimCategory,
  });
  if (query.on) params.set('on', query.on);

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${EFFECTIVE_CLAIM_POLICY_PATH}?${params.toString()}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${token}`,
        'X-Correlation-Id': requestId,
      },
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new EffectiveClaimPolicyError('unavailable', requestId);
  }

  const body: unknown = await res.json().catch(() => null);
  const headerCorrelation = res.headers.get('x-correlation-id')?.trim() || null;

  if (res.status !== 200) {
    const { correlationId, code } = readEnvelopeMeta(body);
    const cid = correlationId || headerCorrelation || requestId;
    if (res.status === 401) {
      throw new EffectiveClaimPolicyError(
        code === 'SESSION_INVALID' ? 'stale-session' : 'session',
        cid
      );
    }
    if (res.status === 403) throw new EffectiveClaimPolicyError('forbidden', cid);
    if (res.status === 422 && code === 'RULE_NOT_APPROVED') {
      throw new EffectiveClaimPolicyError('not-approved', cid);
    }
    if (res.status === 409 && code === 'CONFLICT') {
      throw new EffectiveClaimPolicyError('conflict', cid);
    }
    if (res.status === 400) throw new EffectiveClaimPolicyError('validation', cid);
    throw new EffectiveClaimPolicyError('unavailable', cid);
  }

  const decoded = decodeEffectiveClaimPolicyResponse(body, query);
  if (!decoded) {
    throw new EffectiveClaimPolicyError('invalid', headerCorrelation || requestId);
  }
  return decoded;
}

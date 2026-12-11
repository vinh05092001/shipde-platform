import { sessionFetch as fetch } from '@/lib/session-transport';
import type { ClaimPolicy } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import { isClaimPolicy, isUuid } from '@/features/claim-policies/claim-policies-api';
import { clientRequestId, closed, isObject } from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const CLAIM_POLICIES_PREFIX = '/api/v1/policies/claims';
export const REJECT_REASON_MAX = 500;

export interface ClaimPolicyReadResult {
  policy: ClaimPolicy;
  correlationId: string;
}

export type ClaimPolicyReviewFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'self-review'
  | 'not-found'
  | 'overlap'
  | 'invalid-transition'
  | 'validation'
  | 'invalid'
  | 'unavailable';

export class ClaimPolicyReviewError extends Error {
  readonly kind: ClaimPolicyReviewFailureKind;
  readonly correlationId: string | null;

  constructor(kind: ClaimPolicyReviewFailureKind, correlationId: string | null) {
    super(claimPolicyReviewErrorMessage(kind));
    this.name = 'ClaimPolicyReviewError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function claimPolicyReviewErrorMessage(kind: ClaimPolicyReviewFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên làm việc đã hết hiệu lực. Vui lòng đăng nhập lại.';
    case 'self-review':
      return 'Người tạo hoặc người gửi duyệt không thể tự duyệt hay tự từ chối phiên bản chính sách của chính mình (tách bạch nhiệm vụ).';
    case 'forbidden':
      return 'Vai trò của bạn chưa được cấp quyền thực hiện thao tác này trên chính sách khiếu nại.';
    case 'not-found':
      return 'Không tìm thấy phiên bản chính sách khiếu nại thuộc cửa hàng hiện tại.';
    case 'overlap':
      return 'Khoảng thời gian hiệu lực bị chồng lấn với một phiên bản ĐÃ DUYỆT khác của cùng hãng và loại khiếu nại.';
    case 'invalid-transition':
      return 'Trạng thái phiên bản đã thay đổi nên thao tác này không còn hợp lệ. Hãy tải lại phiên bản.';
    case 'validation':
      return 'Dữ liệu gửi lên chưa hợp lệ. Vui lòng kiểm tra lại và thử lại.';
    case 'invalid':
      return 'Dữ liệu phiên bản chính sách khiếu nại trả về không đúng hợp đồng.';
    default:
      return 'Hệ thống tạm thời không phản hồi. Vui lòng thử lại sau.';
  }
}

/** Validates reject reason per FEAT-CLP-01 D20: 1–500 Unicode code points after NFC, non-blank, no control chars. */
export function validateRejectReason(raw: string): { reason: string } | { error: string } {
  const nfc = raw.normalize('NFC');
  if (nfc.trim().length === 0) {
    return { error: `Lý do từ chối bắt buộc và phải từ 1 đến ${REJECT_REASON_MAX} ký tự.` };
  }
  if (/\p{Cc}/u.test(nfc)) {
    return { error: 'Lý do từ chối không được chứa ký tự điều khiển.' };
  }
  if ([...nfc].length > REJECT_REASON_MAX) {
    return { error: `Lý do từ chối không được vượt quá ${REJECT_REASON_MAX} ký tự.` };
  }
  return { reason: nfc };
}

export function decodeClaimPolicyResponse(
  body: unknown,
  expectedId: string
): ClaimPolicyReadResult | null {
  if (!isObject(body) || !closed(body, ['data', 'meta'])) return null;
  if (!isObject(body.meta) || typeof body.meta.correlation_id !== 'string') return null;
  const correlationId = body.meta.correlation_id;
  if (correlationId.trim() === '') return null;
  if (!isClaimPolicy(body.data)) return null;
  if (!isUuid(expectedId) || body.data.id.toLowerCase() !== expectedId.toLowerCase()) return null;
  return { policy: body.data, correlationId };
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

async function requestPolicy(
  path: string,
  method: 'GET' | 'POST',
  expectedId: string,
  payload?: Record<string, unknown>,
  signal?: AbortSignal
): Promise<ClaimPolicyReadResult> {
  const token = storedSessionToken();
  if (!token) throw new ClaimPolicyReviewError('session', null);

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'X-Correlation-Id': requestId,
        ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(method === 'POST' ? { body: JSON.stringify(payload ?? {}) } : {}),
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ClaimPolicyReviewError('unavailable', requestId);
  }

  const body: unknown = await res.json().catch(() => null);
  const headerCorrelation = res.headers.get('x-correlation-id')?.trim() || null;

  if (res.status !== 200) {
    const { correlationId, code } = readEnvelopeMeta(body);
    const cid = correlationId || headerCorrelation || requestId;
    if (res.status === 401) {
      throw new ClaimPolicyReviewError(
        code === 'SESSION_INVALID' ? 'stale-session' : 'session',
        cid
      );
    }
    if (res.status === 403) {
      throw new ClaimPolicyReviewError(
        code === 'SELF_REVIEW_FORBIDDEN' ? 'self-review' : 'forbidden',
        cid
      );
    }
    if (res.status === 404) throw new ClaimPolicyReviewError('not-found', cid);
    if (res.status === 409) {
      if (code === 'EFFECTIVE_RANGE_OVERLAP') {
        throw new ClaimPolicyReviewError('overlap', cid);
      }
      if (code === 'INVALID_STATE_TRANSITION') {
        throw new ClaimPolicyReviewError('invalid-transition', cid);
      }
      throw new ClaimPolicyReviewError('unavailable', cid);
    }
    if (res.status === 400 || res.status === 413) {
      throw new ClaimPolicyReviewError('validation', cid);
    }
    throw new ClaimPolicyReviewError('unavailable', cid);
  }

  const decoded = decodeClaimPolicyResponse(body, expectedId);
  if (!decoded) {
    throw new ClaimPolicyReviewError('invalid', headerCorrelation || requestId);
  }
  return decoded;
}

export function fetchClaimPolicyById(
  id: string,
  signal?: AbortSignal
): Promise<ClaimPolicyReadResult> {
  return requestPolicy(
    `${CLAIM_POLICIES_PREFIX}/${encodeURIComponent(id)}`,
    'GET',
    id,
    undefined,
    signal
  );
}

export function submitClaimPolicy(
  id: string,
  signal?: AbortSignal
): Promise<ClaimPolicyReadResult> {
  return requestPolicy(
    `${CLAIM_POLICIES_PREFIX}/${encodeURIComponent(id)}/submit`,
    'POST',
    id,
    {},
    signal
  );
}

export function approveClaimPolicy(
  id: string,
  signal?: AbortSignal
): Promise<ClaimPolicyReadResult> {
  return requestPolicy(
    `${CLAIM_POLICIES_PREFIX}/${encodeURIComponent(id)}/approve`,
    'POST',
    id,
    {},
    signal
  );
}

export function rejectClaimPolicy(
  id: string,
  reason: string,
  signal?: AbortSignal
): Promise<ClaimPolicyReadResult> {
  return requestPolicy(
    `${CLAIM_POLICIES_PREFIX}/${encodeURIComponent(id)}/reject`,
    'POST',
    id,
    { reason },
    signal
  );
}

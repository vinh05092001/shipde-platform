import { sessionFetch as fetch } from '@/lib/session-transport';
import { storedSessionToken } from '@/features/branch-activity/api';
import { clientRequestId, isObject } from '@/features/cod-ledger/cod-ledger-api';
import type { QuoteComparisonRequest } from './quote-request';
import type { QuoteComparisonData } from './quote-types';
import { decodeQuoteComparison } from './quote-response';
export * from './quote-request';
export * from './quote-types';
export { decodeComparedOption, decodeQuoteComparison } from './quote-response';
const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const QUOTE_COMPARISON_PATH = '/api/v1/shipping-options/comparison';

export type QuoteComparisonFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'validation'
  | 'budget-exhausted'
  | 'unavailable'
  | 'invalid';

export class QuoteComparisonError extends Error {
  readonly kind: QuoteComparisonFailureKind;
  readonly correlationId: string | null;

  constructor(kind: QuoteComparisonFailureKind, correlationId: string | null) {
    super(quoteComparisonErrorMessage(kind));
    this.name = 'QuoteComparisonError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function quoteComparisonErrorMessage(kind: QuoteComparisonFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Bạn không có quyền lấy và so sánh báo giá vận chuyển.';
    case 'validation':
      return 'Thông số tuyến địa chính, khối lượng, giá trị khai báo hoặc COD không hợp lệ.';
    case 'budget-exhausted':
      return 'Hết ngân sách thời gian lấy báo giá trực tiếp. Vui lòng thử lại.';
    case 'unavailable':
      return 'Máy chủ tạm thời bận. Vui lòng thử lại sau.';
    case 'invalid':
      return 'Phản hồi so sánh báo giá từ máy chủ không đúng định dạng.';
  }
}

const readCorrelationId = (body: unknown): string | null =>
  isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
    ? body.meta.correlation_id || null
    : null;

const readErrorCode = (body: unknown): string | null =>
  isObject(body) && isObject(body.error) && typeof body.error.code === 'string'
    ? body.error.code
    : null;

async function readJsonSafe(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export async function compareLiveQuotes(
  token: string,
  input: QuoteComparisonRequest,
  signal: AbortSignal,
  onForbidden?: (reference: string) => void
): Promise<{ comparison: QuoteComparisonData; correlationId: string | null }> {
  if (storedSessionToken() !== token) {
    throw new QuoteComparisonError('stale-session', null);
  }
  const reqId = clientRequestId();
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${QUOTE_COMPARISON_PATH}`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Correlation-Id': reqId,
      },
      body: JSON.stringify(input),
    });
  } catch {
    throw new QuoteComparisonError('unavailable', reqId);
  }

  if (response.status === 403) onForbidden?.(response.headers.get('x-correlation-id') ?? reqId);
  const body = await readJsonSafe(response);
  const correlationId =
    readCorrelationId(body) ?? response.headers.get('x-correlation-id') ?? reqId;

  if (response.status === 401) throw new QuoteComparisonError('session', correlationId);
  if (response.status === 403) throw new QuoteComparisonError('forbidden', correlationId);
  if (response.status === 400 || response.status === 413) {
    throw new QuoteComparisonError('validation', correlationId);
  }
  if (response.status === 503) {
    if (readErrorCode(body) === 'QUOTE_BUDGET_EXHAUSTED') {
      throw new QuoteComparisonError('budget-exhausted', correlationId);
    }
    throw new QuoteComparisonError('unavailable', correlationId);
  }
  if (response.status !== 200) throw new QuoteComparisonError('unavailable', correlationId);

  const comparison = isObject(body) ? decodeQuoteComparison(body.data) : null;
  if (!comparison) throw new QuoteComparisonError('invalid', correlationId);

  return { comparison, correlationId };
}

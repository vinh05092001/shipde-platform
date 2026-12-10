import { sessionFetch as fetch } from '@/lib/session-transport';
import type { RoutingPolicy, RoutingPolicyInput } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  closed,
  CodLedgerApiError,
  clientRequestId,
  getSessionJson,
  isObject,
  isUuid,
  isVnd,
  oneOf,
} from '@/features/cod-ledger/cod-ledger-api';
import { capabilityOffMessage, capabilityOffOf } from '@/features/shop-entitlements/capability-off';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const ROUTING_POLICY_PATH = '/api/v1/shipping-options/routing-policy';

export const ROUTING_STRATEGIES = ['CHEAPEST', 'FASTEST', 'BALANCED'] as const;
export type RoutingStrategy = (typeof ROUTING_STRATEGIES)[number];

export interface StrategyMeta {
  value: RoutingStrategy;
  label: string;
  summary: string;
  fallbackNote: string;
}

export const STRATEGY_OPTIONS: readonly StrategyMeta[] = [
  {
    value: 'CHEAPEST',
    label: 'Cước phí thấp nhất',
    summary: 'Chọn dịch vụ khả dụng có tổng cước phải trả thấp nhất cho mỗi đơn.',
    fallbackNote: 'Nếu cước bằng nhau, ưu tiên thời gian giao ngắn hơn rồi thứ tự tài khoản hãng.',
  },
  {
    value: 'FASTEST',
    label: 'Giao nhanh nhất',
    summary: 'Chọn dịch vụ khả dụng có thời gian giao dự kiến ngắn nhất.',
    fallbackNote:
      'Dịch vụ chưa có cam kết thời gian giao chỉ xếp sau các dịch vụ có thời gian cụ thể.',
  },
  {
    value: 'BALANCED',
    label: 'Cân bằng cước và tốc độ',
    summary: 'Kết hợp điểm cước phí và tốc độ theo bộ trọng số hiện hành của cửa hàng.',
    fallbackNote:
      'Nếu cửa hàng chưa lưu trọng số riêng, hệ thống dùng tỷ lệ mặc định 50/30 (chuẩn hoá 62,5% cước / 37,5% tốc độ).',
  },
];

export const STRATEGY_LABELS: Record<RoutingStrategy, string> = {
  CHEAPEST: 'Cước phí thấp nhất',
  FASTEST: 'Giao nhanh nhất',
  BALANCED: 'Cân bằng cước và tốc độ',
};

const POLICY_KEYS = ['id', 'version', 'source', 'enabled', 'strategy', 'created_by', 'created_at'];

const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;

function isTimestamp(v: unknown): v is string {
  const m = typeof v === 'string' ? TIMESTAMP.exec(v) : null;
  if (!m) return false;
  const day = new Date(0);
  day.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}

export function isRoutingPolicy(value: unknown): value is RoutingPolicy {
  if (!isObject(value) || !closed(value, POLICY_KEYS)) return false;
  if (typeof value.enabled !== 'boolean') return false;
  if (!oneOf(ROUTING_STRATEGIES, value.strategy)) return false;
  if (value.source === 'DEFAULT') {
    return (
      value.id === null &&
      value.version === 0 &&
      value.created_by === null &&
      value.created_at === null
    );
  }
  if (value.source === 'SHOP') {
    return (
      isUuid(value.id) &&
      isVnd(value.version, 1) &&
      (value.created_by === null || isUuid(value.created_by)) &&
      isTimestamp(value.created_at)
    );
  }
  return false;
}

export function decodeRoutingPolicy(body: unknown): RoutingPolicy | null {
  if (
    !isObject(body) ||
    !closed(body, ['data', 'meta']) ||
    !isObject(body.meta) ||
    typeof body.meta.correlation_id !== 'string' ||
    body.meta.correlation_id.trim() === ''
  ) {
    return null;
  }
  return isRoutingPolicy(body.data) ? body.data : null;
}

const metaId = (body: unknown) =>
  isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
    ? body.meta.correlation_id || null
    : null;

export type SaveFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'conflict'
  | 'validation'
  | 'unavailable';

const SAVE_MESSAGES: Record<SaveFailureKind, string> = {
  session: 'Phiên đăng nhập không còn hiệu lực.',
  'stale-session': 'Tab này đang dùng phiên cũ; một tab khác đã đăng nhập lại.',
  forbidden: 'Vai trò của bạn chưa được cấp quyền thay đổi chính sách tự động chọn hãng.',
  conflict:
    'Chính sách đã được người khác cập nhật trước đó. Hãy tải lại phiên bản mới nhất trước khi lưu.',
  validation: 'Dữ liệu chính sách chưa hợp lệ. Hãy kiểm tra lại lựa chọn rồi thử lưu lại.',
  unavailable: 'Chưa lưu được chính sách lúc này. Các lựa chọn trên màn hình vẫn được giữ nguyên.',
};

export class RoutingPolicySaveError extends Error {
  constructor(
    readonly kind: SaveFailureKind,
    readonly correlationId: string | null,
    readonly details: Promise<string> = Promise.resolve(correlationId ?? clientRequestId()),
    message: string = SAVE_MESSAGES[kind]
  ) {
    super(message);
    this.name = 'RoutingPolicySaveError';
  }
}

export interface PolicyResult {
  policy: RoutingPolicy;
  correlationId: string;
}

export async function loadRoutingPolicy(
  token: string,
  _attempt: number,
  signal: AbortSignal
): Promise<PolicyResult> {
  const { body, correlationId } = await getSessionJson(token, ROUTING_POLICY_PATH, signal);
  const policy = decodeRoutingPolicy(body);
  if (!policy) throw new CodLedgerApiError('unavailable', correlationId);
  return { policy, correlationId };
}

export async function saveRoutingPolicy(
  token: string,
  input: RoutingPolicyInput,
  signal: AbortSignal
): Promise<PolicyResult> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${ROUTING_POLICY_PATH}`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        expected_version: input.expected_version,
        enabled: input.enabled,
        strategy: input.strategy,
      }),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new RoutingPolicySaveError('unavailable', clientRequestId());
  }

  const header = response.headers.get('x-correlation-id');
  if (response.status !== 201) {
    let kind: SaveFailureKind = 'unavailable';
    if (response.status === 401) {
      kind = storedSessionToken() === token ? 'session' : 'stale-session';
    } else if (response.status === 403) {
      kind = 'forbidden';
    } else if (response.status === 409) {
      kind = 'conflict';
    } else if (response.status === 400) {
      kind = 'validation';
    }
    const fallback = header || clientRequestId();
    if (kind === 'forbidden') {
      // FEAT-ADM-06 (QA 10/12 N1): enabling with AUTO_ROUTING switched off is 403 CAPABILITY_DISABLED,
      // not a role refusal; say the platform switched it off.
      const refusal: unknown = await response.json().catch(() => null);
      const off = capabilityOffOf(refusal);
      const id = metaId(refusal) || fallback;
      throw new RoutingPolicySaveError(
        kind,
        id,
        Promise.resolve(id),
        off ? capabilityOffMessage(off) : SAVE_MESSAGES.forbidden
      );
    }
    const details = response.json().then(metaId, () => null);
    throw new RoutingPolicySaveError(
      kind,
      fallback,
      details.then((id) => id ?? fallback)
    );
  }

  const body: unknown = await response.json().catch(() => null);
  const correlationId = metaId(body) || header || clientRequestId();
  const policy = decodeRoutingPolicy(body);
  if (!policy) throw new RoutingPolicySaveError('unavailable', correlationId);
  return { policy, correlationId };
}

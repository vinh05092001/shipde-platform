import { sessionFetch as fetch } from '@/lib/session-transport';
import type { RecommendationWeights, RecommendationWeightsInput } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import {
  closed,
  CodLedgerApiError,
  clientRequestId,
  getSessionJson,
  isObject,
  isUuid,
  isVnd,
} from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const RECOMMENDATION_WEIGHTS_PATH = '/api/v1/shipping-options/recommendation-weights';

const WEIGHT_KEYS = [
  'id',
  'version',
  'source',
  'cost_weight',
  'speed_weight',
  'reliability_weight',
  'created_by',
  'created_at',
];

const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;

function isTimestamp(v: unknown): v is string {
  const m = typeof v === 'string' ? TIMESTAMP.exec(v) : null;
  if (!m) return false;
  const day = new Date(0);
  day.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}

export function isPercentInt(v: unknown): v is number {
  return Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= 100;
}

export function isRecommendationWeights(value: unknown): value is RecommendationWeights {
  if (!isObject(value) || !closed(value, WEIGHT_KEYS)) return false;
  if (
    !isPercentInt(value.cost_weight) ||
    !isPercentInt(value.speed_weight) ||
    !isPercentInt(value.reliability_weight)
  ) {
    return false;
  }
  if (value.cost_weight + value.speed_weight + value.reliability_weight !== 100) return false;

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

export function decodeRecommendationWeights(body: unknown): RecommendationWeights | null {
  if (
    !isObject(body) ||
    !closed(body, ['data', 'meta']) ||
    !isObject(body.meta) ||
    typeof body.meta.correlation_id !== 'string' ||
    body.meta.correlation_id.trim() === ''
  ) {
    return null;
  }
  return isRecommendationWeights(body.data) ? body.data : null;
}

const metaId = (body: unknown) =>
  isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
    ? body.meta.correlation_id || null
    : null;

export type WeightsSaveFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'conflict'
  | 'validation'
  | 'unavailable';

const SAVE_MESSAGES: Record<WeightsSaveFailureKind, string> = {
  session: 'Phiên đăng nhập không còn hiệu lực.',
  'stale-session': 'Tab này đang dùng phiên cũ; một tab khác đã đăng nhập lại.',
  forbidden: 'Vai trò của bạn chưa được cấp quyền thay đổi trọng số gợi ý hãng.',
  conflict:
    'Bộ trọng số đã được người khác cập nhật trước đó. Hãy tải lại phiên bản mới nhất trước khi lưu.',
  validation: 'Ba trọng số phải là số nguyên từ 0 đến 100 và có tổng đúng bằng 100%.',
  unavailable: 'Chưa lưu được trọng số lúc này. Các giá trị bạn đang nhập vẫn được giữ nguyên.',
};

export class RecommendationWeightsSaveError extends Error {
  constructor(
    readonly kind: WeightsSaveFailureKind,
    readonly correlationId: string | null,
    readonly details: Promise<string> = Promise.resolve(correlationId ?? clientRequestId())
  ) {
    super(SAVE_MESSAGES[kind]);
    this.name = 'RecommendationWeightsSaveError';
  }
}

export interface WeightsResult {
  weights: RecommendationWeights;
  correlationId: string;
}

export async function loadRecommendationWeights(
  token: string,
  _attempt: number,
  signal: AbortSignal
): Promise<WeightsResult> {
  const { body, correlationId } = await getSessionJson(token, RECOMMENDATION_WEIGHTS_PATH, signal);
  const weights = decodeRecommendationWeights(body);
  if (!weights) throw new CodLedgerApiError('unavailable', correlationId);
  return { weights, correlationId };
}

export async function saveRecommendationWeights(
  token: string,
  input: RecommendationWeightsInput,
  signal: AbortSignal
): Promise<WeightsResult> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${RECOMMENDATION_WEIGHTS_PATH}`, {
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
        cost_weight: input.cost_weight,
        speed_weight: input.speed_weight,
        reliability_weight: input.reliability_weight,
      }),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new RecommendationWeightsSaveError('unavailable', clientRequestId());
  }

  const header = response.headers.get('x-correlation-id');
  if (response.status !== 201) {
    let kind: WeightsSaveFailureKind = 'unavailable';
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
    const details = response.json().then(metaId, () => null);
    throw new RecommendationWeightsSaveError(
      kind,
      fallback,
      details.then((id) => id ?? fallback)
    );
  }

  const body: unknown = await response.json().catch(() => null);
  const correlationId = metaId(body) || header || clientRequestId();
  const weights = decodeRecommendationWeights(body);
  if (!weights) throw new RecommendationWeightsSaveError('unavailable', correlationId);
  return { weights, correlationId };
}

export function parseWeightInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d{1,3}$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return isPercentInt(num) ? num : null;
}

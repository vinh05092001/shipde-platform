import type {
  RateCalculation,
  RateSimulationInput,
  RateSimulationResponse,
} from '@shipde/contracts';
import {
  clientRequestId,
  isObject,
  kindForStatus,
  type FailureKind,
} from '@/features/claim-policies/claim-policies-api';
import {
  sessionRequest,
  type SessionAnswer,
  type SessionOwner,
} from '@/features/claim-policies/session-request';
import { isRateVersion } from '@/features/rate-versions/rate-versions-api';
import { correlationOf } from '@/features/settlement-policies/settlement-policies-api';
import { simulationSearch, type SimulationQuery } from './simulation-form';

export type RateSimulation = RateSimulationResponse['data'];

/** `missing` is the canonical 404: unknown, another shop's or an out-of-grant version (D16). */
export type SimulationFailureKind = FailureKind | 'missing';

/** Fixed Vietnamese text per kind: server messages are never shown (D16). */
const MESSAGES: Record<SimulationFailureKind, string> = {
  session: 'Phiên đăng nhập không còn hiệu lực.',
  replaced: 'Phiên này đã được thay bằng một lần đăng nhập khác.',
  forbidden: 'Vai trò của bạn chưa được cấp quyền xem biểu giá và chính sách hợp đồng.',
  validation: 'Máy chủ không nhận ví dụ này. Hãy kiểm tra lại vùng, cân nặng và kích thước.',
  unavailable: 'Chưa tính được ví dụ. Không có dữ liệu nào bị thay đổi.',
  missing: 'Không tìm thấy phiên bản biểu giá này trong cửa hàng và tài khoản hãng bạn được xem.',
};

export class RateSimulationApiError extends Error {
  constructor(
    readonly kind: SimulationFailureKind,
    readonly correlationId: string
  ) {
    super(MESSAGES[kind]);
    this.name = 'RateSimulationApiError';
  }
}

const REASONS = ['ZONE_NOT_PRICED', 'ABOVE_LAST_BRACKET', 'AMOUNT_OUT_OF_RANGE'];
const CALCULATION_KEYS = `outcome incomplete_reason volumetric_g chargeable_g rounded_g bracket
  extra_steps fee_vnd pre_tax_vnd vat_vnd total_vnd`.split(/\s+/);
const AMOUNTS = ['fee_vnd', 'pre_tax_vnd', 'vat_vnd', 'total_vnd'] as const;

const closed = (v: unknown, keys: string[]): v is Record<string, unknown> =>
  isObject(v) && Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
const isInt = (v: unknown, min: number, max = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= max;

function isBracket(v: unknown) {
  return closed(v, ['up_to_g', 'fee_vnd']) && isInt(v.up_to_g, 1, 1e6) && isInt(v.fee_vnd, 0, 1e9);
}

function isExtraSteps(v: unknown) {
  return (
    closed(v, ['step_g', 'fee_vnd', 'count']) &&
    isInt(v.step_g, 1, 1e6) &&
    isInt(v.fee_vnd, 0, 1e9) &&
    isInt(v.count, 1)
  );
}

/** The closed calculation with the A1 consistency: amounts exactly when it was priced (D15). */
export function isRateCalculation(v: unknown): v is RateCalculation {
  if (!closed(v, CALCULATION_KEYS)) return false;
  const shape =
    (v.volumetric_g === null || isInt(v.volumetric_g, 0)) &&
    isInt(v.chargeable_g, 0) &&
    isInt(v.rounded_g, 1) &&
    (v.bracket === null || isBracket(v.bracket)) &&
    (v.extra_steps === null || isExtraSteps(v.extra_steps));
  if (!shape) return false;
  if (v.outcome === 'CALCULATED')
    return v.incomplete_reason === null && AMOUNTS.every((key) => isInt(v[key], 0));
  if (v.outcome === 'DATA_INCOMPLETE')
    return REASONS.includes(v.incomplete_reason as string) && AMOUNTS.every((k) => v[k] === null);
  return false;
}

/** The answer's input must be the example that was sent, key for key. */
function sameInput(v: unknown, sent: RateSimulationInput): boolean {
  if (!closed(v, ['zone', 'actual_weight_g', 'dimensions_cm'])) return false;
  if (v.zone !== sent.zone || v.actual_weight_g !== sent.actual_weight_g) return false;
  const box = sent.dimensions_cm;
  if (box === null) return v.dimensions_cm === null;
  const got = v.dimensions_cm;
  return (
    closed(got, ['length', 'width', 'height']) &&
    got.length === box.length &&
    got.width === box.width &&
    got.height === box.height
  );
}

/** Strict decode of RateSimulationResponse for the example sent; anything else is no data (D15). */
export function decodeSimulationBody(body: unknown, sent: SimulationQuery): RateSimulation | null {
  if (!isObject(body) || !isObject(body.meta)) return null;
  const correlation = body.meta.correlation_id;
  if (typeof correlation !== 'string' || correlation === '') return null;
  const data = body.data;
  if (!closed(data, ['rate_version', 'input', 'calculation'])) return null;
  if (!isRateVersion(data.rate_version) || data.rate_version.id !== sent.id) return null;
  if (!sameInput(data.input, sent.input) || !isRateCalculation(data.calculation)) return null;
  return data as RateSimulation;
}

export interface LoadedSimulation {
  simulation: RateSimulation;
  correlationId: string;
}

/** GET /rates/versions/{id}/simulation with only the checked example (D14). */
export async function fetchRateSimulation(
  owner: SessionOwner | null,
  query: SimulationQuery,
  signal: AbortSignal
): Promise<LoadedSimulation> {
  const path = `/api/v1/rates/versions/${encodeURIComponent(query.id)}/simulation?${simulationSearch(query)}`;
  let answer: SessionAnswer;
  try {
    answer = await sessionRequest(owner, path, { signal });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new RateSimulationApiError('unavailable', clientRequestId());
  }
  const correlationId = correlationOf(answer);
  if (answer.outcome === 'replaced') throw new RateSimulationApiError('replaced', correlationId);
  if (answer.outcome === 'expired') throw new RateSimulationApiError('session', correlationId);
  const { status } = answer;
  if (status === 404) throw new RateSimulationApiError('missing', correlationId);
  if (status === null || status < 200 || status > 299)
    throw new RateSimulationApiError(kindForStatus(status ?? 0), correlationId);
  const simulation = decodeSimulationBody(answer.body, query);
  if (!simulation) throw new RateSimulationApiError('unavailable', correlationId);
  return { simulation, correlationId };
}

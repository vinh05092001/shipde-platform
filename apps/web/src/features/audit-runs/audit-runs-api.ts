import { sessionFetch as fetch } from '@/lib/session-transport';
import type { AuditRun } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import { clientRequestId, closed, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const createAuditRunPath = (shipmentId: string) =>
  `/api/v1/shipments/${encodeURIComponent(shipmentId)}/audit-runs`;

export const getAuditRunPath = (runId: string) => `/api/v1/audit-runs/${encodeURIComponent(runId)}`;

export const IDEMPOTENCY_KEY_RE = /^[!-~]{16,128}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const CARRIER_CODES = new Set<string>(['GHN', 'GHTK', 'VTP', 'JT', 'SPX', 'BEST', 'NINJAVAN']);
const ROUTE_TYPES = new Set<string>(['INTRA_PROVINCE', 'INTER_PROVINCE']);
const RESULT_STATUSES = new Set<string>([
  'CALCULATED',
  'DATA_INCOMPLETE',
  'NO_RATE',
  'RATE_AMBIGUOUS',
]);
const WEIGHT_BASES = new Set<string>(['CARRIER_CHARGED', 'SHOP_DECLARED', 'VOLUMETRIC']);
const RESULT_REASONS = new Set<string>([
  'WEIGHT_MISSING',
  'DIMENSIONS_INVALID',
  'ROUTE_UNRESOLVED',
  'NO_RATE_CARD',
  'RATE_CARD_OVERLAP',
  'RATE_CARD_INVALID',
  'NO_TIER',
  'TIER_OVERLAP',
  'TIER_INVALID',
  'TOO_MANY_TIERS',
  'ZONE_UNRESOLVED',
  'ZONE_NOT_PRICED',
  'ABOVE_LAST_BRACKET',
  'AMOUNT_OUT_OF_RANGE',
]);

export type AuditRunFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'not-found'
  | 'idempotency-conflict'
  | 'run-conflict'
  | 'validation'
  | 'unavailable'
  | 'invalid';

export class AuditRunError extends Error {
  readonly kind: AuditRunFailureKind;
  readonly correlationId: string | null;

  constructor(kind: AuditRunFailureKind, correlationId: string | null) {
    super(auditRunErrorMessage(kind));
    this.name = 'AuditRunError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function auditRunErrorMessage(kind: AuditRunFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên làm việc đã hết hiệu lực. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Tài khoản không có đủ quyền chạy kiểm toán và xem bảng giá hợp đồng.';
    case 'not-found':
      return 'Không tìm thấy vận đơn hoặc lần chạy kiểm toán trong phạm vi được phép.';
    case 'idempotency-conflict':
      return 'Khóa chống trùng (Idempotency-Key) này đã được dùng cho một vận đơn khác. Hãy tạo khóa mới rồi chạy lại.';
    case 'run-conflict':
      return 'Có một lần chạy kiểm toán đồng thời vừa ghi nhận. Vui lòng thử chạy lại với khóa chống trùng mới.';
    case 'validation':
      return 'Mã vận đơn hoặc khóa chống trùng chưa hợp lệ.';
    case 'invalid':
      return 'Dữ liệu lần chạy kiểm toán trả về không đúng định dạng kỳ vọng.';
    default:
      return 'Hệ thống kiểm toán tạm thời không phản hồi. Vui lòng thử lại sau.';
  }
}

export function isValidIdempotencyKey(value: string): boolean {
  return IDEMPOTENCY_KEY_RE.test(value);
}

export function generateAuditIdempotencyKey(): string {
  return `aud-${clientRequestId()}`;
}

export function validateCreateAuditRunArgs(
  shipmentId: string,
  idempotencyKey: string
): { shipmentId: string; idempotencyKey: string } | { error: string } {
  const cleanShipmentId = shipmentId.trim();
  if (!isUuid(cleanShipmentId)) {
    return { error: 'Mã vận đơn cần kiểm toán không đúng định dạng.' };
  }
  const cleanKey = idempotencyKey.trim();
  if (!isValidIdempotencyKey(cleanKey)) {
    return {
      error: 'Idempotency-Key phải dài 16–128 ký tự ASCII in được (không chứa khoảng trắng).',
    };
  }
  return { shipmentId: cleanShipmentId, idempotencyKey: cleanKey };
}

function isUuidString(value: unknown): value is string {
  return typeof value === 'string' && isUuid(value);
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isPosInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isNullableInt(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isSafeInteger(value));
}

function isNullablePosInt(value: unknown): value is number | null {
  return value === null || isPosInt(value);
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isNullableFiniteNumber(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value));
}

function decodeRateCard(raw: unknown): AuditRun['rules']['rate_cards'][number] {
  if (!isObject(raw)) throw new Error('invalid');
  if (!closed(raw, ['id', 'version', 'effective_from', 'effective_to', 'volumetric_divisor'])) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.id) ||
    typeof raw.version !== 'number' ||
    !Number.isSafeInteger(raw.version) ||
    typeof raw.effective_from !== 'string' ||
    !DATE_RE.test(raw.effective_from) ||
    !(
      raw.effective_to === null ||
      (typeof raw.effective_to === 'string' && DATE_RE.test(raw.effective_to))
    ) ||
    typeof raw.volumetric_divisor !== 'number' ||
    !Number.isSafeInteger(raw.volumetric_divisor)
  ) {
    throw new Error('invalid');
  }
  return {
    id: raw.id,
    version: raw.version,
    effective_from: raw.effective_from,
    effective_to: raw.effective_to,
    volumetric_divisor: raw.volumetric_divisor,
  };
}

function decodeRuleTier(raw: unknown): AuditRun['rules']['tiers'][number] {
  if (!isObject(raw)) throw new Error('invalid');
  if (!closed(raw, ['weight_from_g', 'weight_to_g', 'base_fee', 'step_fee', 'step_weight_g'])) {
    throw new Error('invalid');
  }
  if (
    typeof raw.weight_from_g !== 'number' ||
    !Number.isSafeInteger(raw.weight_from_g) ||
    typeof raw.weight_to_g !== 'number' ||
    !Number.isSafeInteger(raw.weight_to_g) ||
    typeof raw.base_fee !== 'number' ||
    !Number.isSafeInteger(raw.base_fee) ||
    typeof raw.step_fee !== 'number' ||
    !Number.isSafeInteger(raw.step_fee) ||
    typeof raw.step_weight_g !== 'number' ||
    !Number.isSafeInteger(raw.step_weight_g)
  ) {
    throw new Error('invalid');
  }
  return {
    weight_from_g: raw.weight_from_g,
    weight_to_g: raw.weight_to_g,
    base_fee: raw.base_fee,
    step_fee: raw.step_fee,
    step_weight_g: raw.step_weight_g,
  };
}

function decodeDimensions(raw: unknown): AuditRun['inputs']['shipment']['dimensions'] {
  if (raw === null) return null;
  if (!isObject(raw)) throw new Error('invalid');
  if (!closed(raw, ['length', 'width', 'height'])) throw new Error('invalid');
  if (
    !isNullableFiniteNumber(raw.length) ||
    !isNullableFiniteNumber(raw.width) ||
    !isNullableFiniteNumber(raw.height)
  ) {
    throw new Error('invalid');
  }
  return { length: raw.length, width: raw.width, height: raw.height };
}

function decodeResultComponent(raw: unknown): AuditRun['result']['components'][number] {
  if (!isObject(raw)) throw new Error('invalid');
  if (raw.code === 'BASE_FREIGHT' && 'tier' in raw) {
    if (!closed(raw, ['code', 'amount', 'tier'])) throw new Error('invalid');
    if (!isNonNegInt(raw.amount) || !isObject(raw.tier)) throw new Error('invalid');
    if (
      !closed(raw.tier, [
        'weight_from_g',
        'weight_to_g',
        'base_fee',
        'step_fee',
        'step_weight_g',
        'steps',
      ])
    ) {
      throw new Error('invalid');
    }
    if (
      !isNonNegInt(raw.tier.weight_from_g) ||
      !isPosInt(raw.tier.weight_to_g) ||
      !isNonNegInt(raw.tier.base_fee) ||
      !isNonNegInt(raw.tier.step_fee) ||
      !isNonNegInt(raw.tier.step_weight_g) ||
      !isNonNegInt(raw.tier.steps)
    ) {
      throw new Error('invalid');
    }
    return {
      code: 'BASE_FREIGHT',
      amount: raw.amount,
      tier: {
        weight_from_g: raw.tier.weight_from_g,
        weight_to_g: raw.tier.weight_to_g,
        base_fee: raw.tier.base_fee,
        step_fee: raw.tier.step_fee,
        step_weight_g: raw.tier.step_weight_g,
        steps: raw.tier.steps,
      },
    };
  }
  throw new Error('invalid');
}

function decodeResult(raw: unknown): AuditRun['result'] {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'shipment_id',
      'carrier_code',
      'tracking_code',
      'status',
      'reasons',
      'authoritative',
      'rate_card',
      'route_type',
      'weight',
      'components',
      'uncovered_components',
      'expected_total',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.shipment_id) ||
    typeof raw.carrier_code !== 'string' ||
    !CARRIER_CODES.has(raw.carrier_code) ||
    typeof raw.tracking_code !== 'string' ||
    typeof raw.status !== 'string' ||
    !RESULT_STATUSES.has(raw.status) ||
    !Array.isArray(raw.reasons) ||
    typeof raw.authoritative !== 'boolean' ||
    !(
      raw.route_type === null ||
      (typeof raw.route_type === 'string' && ROUTE_TYPES.has(raw.route_type))
    ) ||
    !isObject(raw.weight) ||
    !Array.isArray(raw.components) ||
    raw.components.length > 2 ||
    !Array.isArray(raw.uncovered_components) ||
    !(raw.expected_total === null || isNonNegInt(raw.expected_total))
  ) {
    throw new Error('invalid');
  }
  const reasons: AuditRun['result']['reasons'] = [];
  for (const r of raw.reasons) {
    if (typeof r !== 'string' || !RESULT_REASONS.has(r)) throw new Error('invalid');
    reasons.push(r as AuditRun['result']['reasons'][number]);
  }
  const uncovered: string[] = [];
  for (const item of raw.uncovered_components) {
    if (typeof item !== 'string') throw new Error('invalid');
    uncovered.push(item);
  }
  if (
    !closed(raw.weight, [
      'basis',
      'chargeable_g',
      'carrier_charged_g',
      'declared_g',
      'volumetric_g',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !(
      raw.weight.basis === null ||
      (typeof raw.weight.basis === 'string' && WEIGHT_BASES.has(raw.weight.basis))
    ) ||
    !isNullablePosInt(raw.weight.chargeable_g) ||
    !isNullablePosInt(raw.weight.carrier_charged_g) ||
    !isNullablePosInt(raw.weight.declared_g) ||
    !isNullablePosInt(raw.weight.volumetric_g)
  ) {
    throw new Error('invalid');
  }

  return {
    shipment_id: raw.shipment_id,
    carrier_code: raw.carrier_code as AuditRun['result']['carrier_code'],
    tracking_code: raw.tracking_code,
    status: raw.status as AuditRun['result']['status'],
    reasons,
    authoritative: raw.authoritative,
    rate_card: raw.rate_card === null ? null : decodeRateCard(raw.rate_card),
    route_type: raw.route_type as AuditRun['result']['route_type'],
    weight: {
      basis: raw.weight.basis as AuditRun['result']['weight']['basis'],
      chargeable_g: raw.weight.chargeable_g,
      carrier_charged_g: raw.weight.carrier_charged_g,
      declared_g: raw.weight.declared_g,
      volumetric_g: raw.weight.volumetric_g,
    },
    components: raw.components.map(decodeResultComponent),
    uncovered_components: uncovered,
    expected_total: raw.expected_total,
  };
}

export function decodeAuditRun(raw: unknown): AuditRun {
  if (!isObject(raw)) throw new Error('invalid');
  if (
    !closed(raw, [
      'id',
      'shipment_id',
      'run_number',
      'previous_run_id',
      'rule_set',
      'rule_version',
      'input_snapshot_hash',
      'created_by',
      'created_at',
      'inputs',
      'rules',
      'result',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(raw.id) ||
    !isUuidString(raw.shipment_id) ||
    !isPosInt(raw.run_number) ||
    !(raw.previous_run_id === null || isUuidString(raw.previous_run_id)) ||
    raw.rule_set !== 'EXPECTED_BASE_FREIGHT' ||
    raw.rule_version !== 1 ||
    typeof raw.input_snapshot_hash !== 'string' ||
    !SHA256_RE.test(raw.input_snapshot_hash) ||
    !isUuidString(raw.created_by) ||
    typeof raw.created_at !== 'string' ||
    !isObject(raw.inputs) ||
    !isObject(raw.rules)
  ) {
    throw new Error('invalid');
  }
  if ((raw.run_number === 1) !== (raw.previous_run_id === null)) {
    throw new Error('invalid');
  }

  if (!closed(raw.inputs, ['shipment', 'origin', 'destination', 'route_type'])) {
    throw new Error('invalid');
  }
  if (
    !isObject(raw.inputs.shipment) ||
    !isObject(raw.inputs.origin) ||
    !isObject(raw.inputs.destination) ||
    !(
      raw.inputs.route_type === null ||
      (typeof raw.inputs.route_type === 'string' && ROUTE_TYPES.has(raw.inputs.route_type))
    )
  ) {
    throw new Error('invalid');
  }

  const ship = raw.inputs.shipment;
  if (
    !closed(ship, [
      'id',
      'tracking_code',
      'carrier_code',
      'carrier_account_id',
      'created_at',
      'declared_weight_g',
      'charged_weight_g',
      'dimensions',
    ])
  ) {
    throw new Error('invalid');
  }
  if (
    !isUuidString(ship.id) ||
    typeof ship.tracking_code !== 'string' ||
    typeof ship.carrier_code !== 'string' ||
    !CARRIER_CODES.has(ship.carrier_code) ||
    !isUuidString(ship.carrier_account_id) ||
    typeof ship.created_at !== 'string' ||
    typeof ship.declared_weight_g !== 'number' ||
    !Number.isSafeInteger(ship.declared_weight_g) ||
    !isNullableInt(ship.charged_weight_g)
  ) {
    throw new Error('invalid');
  }

  const origin = raw.inputs.origin;
  if (!closed(origin, ['warehouse_id', 'province'])) throw new Error('invalid');
  if (!isNullableString(origin.warehouse_id) || !isNullableString(origin.province)) {
    throw new Error('invalid');
  }

  const destination = raw.inputs.destination;
  if (!closed(destination, ['order_id', 'province'])) throw new Error('invalid');
  if (!isUuidString(destination.order_id) || !isNullableString(destination.province)) {
    throw new Error('invalid');
  }

  const rules = raw.rules;
  if (!closed(rules, ['rule_set', 'rule_version', 'rate_date', 'rate_cards', 'tiers'])) {
    throw new Error('invalid');
  }
  if (
    rules.rule_set !== 'EXPECTED_BASE_FREIGHT' ||
    rules.rule_version !== 1 ||
    typeof rules.rate_date !== 'string' ||
    !DATE_RE.test(rules.rate_date) ||
    !Array.isArray(rules.rate_cards) ||
    rules.rate_cards.length > 2 ||
    !Array.isArray(rules.tiers) ||
    rules.tiers.length > 201
  ) {
    throw new Error('invalid');
  }

  return {
    id: raw.id,
    shipment_id: raw.shipment_id,
    run_number: raw.run_number,
    previous_run_id: raw.previous_run_id,
    rule_set: 'EXPECTED_BASE_FREIGHT',
    rule_version: 1,
    input_snapshot_hash: raw.input_snapshot_hash,
    created_by: raw.created_by,
    created_at: raw.created_at,
    inputs: {
      shipment: {
        id: ship.id,
        tracking_code: ship.tracking_code,
        carrier_code: ship.carrier_code as AuditRun['inputs']['shipment']['carrier_code'],
        carrier_account_id: ship.carrier_account_id,
        created_at: ship.created_at,
        declared_weight_g: ship.declared_weight_g,
        charged_weight_g: ship.charged_weight_g,
        dimensions: decodeDimensions(ship.dimensions),
      },
      origin: {
        warehouse_id: origin.warehouse_id,
        province: origin.province,
      },
      destination: {
        order_id: destination.order_id,
        province: destination.province,
      },
      route_type: raw.inputs.route_type as AuditRun['inputs']['route_type'],
    },
    rules: {
      rule_set: 'EXPECTED_BASE_FREIGHT',
      rule_version: 1,
      rate_date: rules.rate_date,
      rate_cards: rules.rate_cards.map(decodeRateCard),
      tiers: rules.tiers.map(decodeRuleTier),
    },
    result: decodeResult(raw.result),
  };
}

function readEnvelopeMeta(body: unknown): { correlationId: string | null; code: string | null } {
  if (!isObject(body)) return { correlationId: null, code: null };
  const correlationId =
    isObject(body.meta) && typeof body.meta.correlation_id === 'string'
      ? body.meta.correlation_id
      : null;
  const code = isObject(body.error) && typeof body.error.code === 'string' ? body.error.code : null;
  return { correlationId, code };
}

function classifyHttpError(status: number, body: unknown, fallbackCid: string): AuditRunError {
  const { correlationId, code } = readEnvelopeMeta(body);
  const cid = correlationId || fallbackCid;
  if (status === 401) {
    return new AuditRunError(code === 'SESSION_INVALID' ? 'stale-session' : 'session', cid);
  }
  if (status === 403) return new AuditRunError('forbidden', cid);
  if (status === 404) return new AuditRunError('not-found', cid);
  if (status === 409) {
    if (code === 'IDEMPOTENCY_CONFLICT') return new AuditRunError('idempotency-conflict', cid);
    return new AuditRunError('run-conflict', cid);
  }
  if (status === 400) return new AuditRunError('validation', cid);
  return new AuditRunError('unavailable', cid);
}

function decodeRunResponse(
  body: unknown,
  fallbackCid: string
): { run: AuditRun; correlationId: string } {
  if (!isObject(body)) throw new AuditRunError('invalid', fallbackCid);
  try {
    if (!closed(body, ['data', 'meta'])) throw new Error('invalid');
    if (!isObject(body.meta)) throw new Error('invalid');
    if (!closed(body.meta, ['correlation_id'])) throw new Error('invalid');
    if (typeof body.meta.correlation_id !== 'string' || !body.meta.correlation_id.trim()) {
      throw new Error('invalid');
    }
    return {
      run: decodeAuditRun(body.data),
      correlationId: body.meta.correlation_id,
    };
  } catch {
    throw new AuditRunError('invalid', fallbackCid);
  }
}

export interface CreateAuditRunResult {
  run: AuditRun;
  created: boolean;
  correlationId: string;
}

export async function createShipmentAuditRun(
  shipmentId: string,
  idempotencyKey: string,
  signal?: AbortSignal,
  sessionToken?: string
): Promise<CreateAuditRunResult> {
  const token = sessionToken ?? storedSessionToken();
  if (!token) throw new AuditRunError('session', null);

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${createAuditRunPath(shipmentId)}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': idempotencyKey,
        'X-Correlation-Id': requestId,
      },
      cache: 'no-store',
      signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new AuditRunError('unavailable', requestId);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (res.status !== 200 && res.status !== 201) {
    throw classifyHttpError(res.status, body, requestId);
  }

  const decoded = decodeRunResponse(body, requestId);
  return {
    run: decoded.run,
    created: res.status === 201,
    correlationId: decoded.correlationId,
  };
}

export async function fetchAuditRun(
  runId: string,
  signal?: AbortSignal,
  sessionToken?: string
): Promise<{ run: AuditRun; correlationId: string }> {
  const token = sessionToken ?? storedSessionToken();
  if (!token) throw new AuditRunError('session', null);

  const requestId = clientRequestId();
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${getAuditRunPath(runId)}`, {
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
    throw new AuditRunError('unavailable', requestId);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }

  if (res.status !== 200) {
    throw classifyHttpError(res.status, body, requestId);
  }

  return decodeRunResponse(body, requestId);
}

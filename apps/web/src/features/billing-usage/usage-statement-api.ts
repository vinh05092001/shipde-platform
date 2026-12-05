import type {
  BillingAdjustment,
  BillingAdjustmentRequest,
  UsagePriceVersion,
  UsageStatement,
  UsageStatementLine,
} from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import { clientRequestId, closed, isObject } from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export type UsageStatementFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'validation'
  | 'unavailable'
  | 'invalid';

export class UsageStatementError extends Error {
  readonly kind: UsageStatementFailureKind;
  readonly correlationId: string | null;

  constructor(kind: UsageStatementFailureKind, correlationId: string | null) {
    super(usageErrorMessage(kind));
    this.name = 'UsageStatementError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function usageErrorMessage(kind: UsageStatementFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Bạn không có quyền xem toàn bộ bảng kê sử dụng của cửa hàng (cần quyền đối soát toàn cửa hàng).';
    case 'validation':
      return 'Kỳ bảng kê hoặc tham số phân trang không hợp lệ. Vui lòng kiểm tra định dạng YYYY-MM.';
    case 'unavailable':
      return 'Không thể tải bảng kê sử dụng lúc này. Vui lòng thử lại.';
    case 'invalid':
      return 'Dữ liệu bảng kê sử dụng từ máy chủ không đúng định dạng.';
  }
}

export type AdjustmentFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'not-found'
  | 'invalid-transition'
  | 'idempotency-conflict'
  | 'validation'
  | 'unavailable'
  | 'invalid';

export class BillingAdjustmentError extends Error {
  readonly kind: AdjustmentFailureKind;
  readonly correlationId: string | null;

  constructor(kind: AdjustmentFailureKind, correlationId: string | null) {
    super(adjustmentErrorMessage(kind));
    this.name = 'BillingAdjustmentError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function adjustmentErrorMessage(kind: AdjustmentFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Bạn không có quyền điều chỉnh phí sử dụng của toàn cửa hàng.';
    case 'not-found':
      return 'Không tìm thấy khoản tính phí tương ứng trong cửa hàng của bạn.';
    case 'invalid-transition':
      return 'Không thể thực hiện điều chỉnh này: khoản phí đã được miễn giảm hoặc chưa từng bị miễn giảm.';
    case 'idempotency-conflict':
      return 'Yêu cầu điều chỉnh bị xung đột khóa chống trùng lặp với nội dung khác.';
    case 'validation':
      return 'Thông tin điều chỉnh không hợp lệ. Vui lòng kiểm tra loại điều chỉnh và lý do.';
    case 'unavailable':
      return 'Máy chủ tạm thời bận. Giữ nguyên biểu mẫu và bấm thử lại.';
    case 'invalid':
      return 'Phản hồi điều chỉnh phí từ máy chủ không hợp lệ.';
  }
}

const PERIOD_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

export function isValidPeriod(value: string): boolean {
  if (!PERIOD_RE.test(value)) return false;
  const year = Number(value.slice(0, 4));
  return year >= 2000;
}

export function currentVietnamPeriod(now: Date = new Date()): string {
  const vn = new Date(now.getTime() + VN_OFFSET_MS);
  const year = vn.getUTCFullYear();
  const month = String(vn.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function shiftPeriod(period: string, deltaMonths: number): string {
  if (!isValidPeriod(period)) return period;
  const year = Number(period.slice(0, 4));
  const monthIndex = Number(period.slice(5, 7)) - 1;
  const shifted = new Date(Date.UTC(year, monthIndex + deltaMonths, 1));
  const nextYear = shifted.getUTCFullYear();
  if (nextYear < 2000) return '2000-01';
  return `${nextYear}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}`;
}

const asNonEmptyString = (v: unknown): string | null =>
  typeof v === 'string' && v.trim() !== '' ? v : null;

const asInt = (v: unknown): number | null =>
  typeof v === 'number' && Number.isSafeInteger(v) ? v : null;

const asNullableInt = (v: unknown): number | null | undefined => {
  if (v === null) return null;
  return typeof v === 'number' && Number.isSafeInteger(v) ? v : undefined;
};

const readCorrelationId = (body: unknown): string | null =>
  isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
    ? body.meta.correlation_id || null
    : null;

const readErrorCode = (body: unknown): string | null =>
  isObject(body) && isObject(body.error) && typeof body.error.code === 'string'
    ? body.error.code
    : null;

const LINE_KINDS = new Set<UsageStatementLine['kind']>(['CHARGE', 'WAIVER', 'REINSTATEMENT']);
const REASON_CODES = new Set<UsageStatementLine['reason_code']>([
  'FIRST_CONCLUSIVE_AUDIT',
  'AUDIT_REVERSED',
  'DUPLICATE_WAYBILL',
  'GOODWILL',
  'CORRECTION',
]);
const ADJUSTMENT_KINDS = new Set<BillingAdjustment['kind']>(['WAIVER', 'REINSTATEMENT']);

const PRICE_VERSION_KEYS = ['id', 'code', 'unit_price_vnd', 'effective_from'];
const EVIDENCE_KEYS = [
  'statement_id',
  'statement_row_id',
  'line_number',
  'shipment_id',
  'billed_at',
];
const LINE_KEYS = [
  'kind',
  'id',
  'occurred_at',
  'units',
  'reason_code',
  'waybill',
  'carrier_account_id',
  'billable_event_id',
  'evidence',
  'price_version',
  'amount_vnd',
];
const TOTALS_KEYS = [
  'charged_waybills',
  'waived',
  'reinstated',
  'net_units',
  'amount_vnd',
  'unpriced_lines',
];
const STATEMENT_KEYS = ['period', 'timezone', 'period_start', 'period_end', 'totals', 'lines'];
const ADJUSTMENT_KEYS = [
  'id',
  'billable_event_id',
  'waybill',
  'carrier_account_id',
  'kind',
  'units',
  'reason_code',
  'created_by',
  'created_at',
  'charge_net_units',
];

export function decodeUsagePriceVersion(raw: unknown): UsagePriceVersion | null {
  if (!isObject(raw) || !closed(raw, PRICE_VERSION_KEYS)) return null;
  const id = asNonEmptyString(raw.id);
  const code = asNonEmptyString(raw.code);
  const unitPriceVnd = asInt(raw.unit_price_vnd);
  const effectiveFrom = asNonEmptyString(raw.effective_from);
  if (!id || !code || unitPriceVnd === null || unitPriceVnd < 0 || !effectiveFrom) return null;
  return { id, code, unit_price_vnd: unitPriceVnd, effective_from: effectiveFrom };
}

export function decodeUsageStatementLine(raw: unknown): UsageStatementLine | null {
  if (!isObject(raw) || !closed(raw, LINE_KEYS)) return null;

  const kind = asNonEmptyString(raw.kind) as UsageStatementLine['kind'] | null;
  if (!kind || !LINE_KINDS.has(kind)) return null;

  const id = asNonEmptyString(raw.id);
  const occurredAt = asNonEmptyString(raw.occurred_at);
  const units = raw.units === 1 || raw.units === -1 ? raw.units : null;
  const reasonCode = asNonEmptyString(raw.reason_code) as UsageStatementLine['reason_code'] | null;
  const waybill = asNonEmptyString(raw.waybill);
  const carrierAccountId = asNonEmptyString(raw.carrier_account_id);
  const billableEventId = asNonEmptyString(raw.billable_event_id);

  if (
    !id ||
    !occurredAt ||
    units === null ||
    !reasonCode ||
    !REASON_CODES.has(reasonCode) ||
    !waybill ||
    !carrierAccountId ||
    !billableEventId
  ) {
    return null;
  }

  if (kind === 'WAIVER' && units !== -1) return null;
  if ((kind === 'CHARGE' || kind === 'REINSTATEMENT') && units !== 1) return null;

  if (!isObject(raw.evidence) || !closed(raw.evidence, EVIDENCE_KEYS)) return null;
  const statementId = asNonEmptyString(raw.evidence.statement_id);
  const statementRowId = asNonEmptyString(raw.evidence.statement_row_id);
  const lineNumber = asNullableInt(raw.evidence.line_number);
  const shipmentId = asNonEmptyString(raw.evidence.shipment_id);
  const billedAt = asNonEmptyString(raw.evidence.billed_at);
  if (
    !statementId ||
    !statementRowId ||
    lineNumber === undefined ||
    (lineNumber !== null && lineNumber < 1) ||
    !shipmentId ||
    !billedAt
  ) {
    return null;
  }

  let priceVersion: UsagePriceVersion | null = null;
  if (raw.price_version !== null) {
    priceVersion = decodeUsagePriceVersion(raw.price_version);
    if (!priceVersion) return null;
  }

  const amountVnd = asNullableInt(raw.amount_vnd);
  if (amountVnd === undefined) return null;
  if (priceVersion === null && amountVnd !== null) return null;
  if (priceVersion !== null && amountVnd !== units * priceVersion.unit_price_vnd) return null;

  return {
    kind,
    id,
    occurred_at: occurredAt,
    units,
    reason_code: reasonCode,
    waybill,
    carrier_account_id: carrierAccountId,
    billable_event_id: billableEventId,
    evidence: {
      statement_id: statementId,
      statement_row_id: statementRowId,
      line_number: lineNumber,
      shipment_id: shipmentId,
      billed_at: billedAt,
    },
    price_version: priceVersion,
    amount_vnd: amountVnd,
  };
}

export function decodeUsageStatement(raw: unknown): UsageStatement | null {
  if (!isObject(raw) || !closed(raw, STATEMENT_KEYS)) return null;

  const period = asNonEmptyString(raw.period);
  const timezone = raw.timezone === 'Asia/Ho_Chi_Minh' ? 'Asia/Ho_Chi_Minh' : null;
  const periodStart = asNonEmptyString(raw.period_start);
  const periodEnd = asNonEmptyString(raw.period_end);
  if (!period || !isValidPeriod(period) || !timezone || !periodStart || !periodEnd) return null;

  if (!isObject(raw.totals) || !closed(raw.totals, TOTALS_KEYS)) return null;
  const chargedWaybills = asInt(raw.totals.charged_waybills);
  const waived = asInt(raw.totals.waived);
  const reinstated = asInt(raw.totals.reinstated);
  const netUnits = asInt(raw.totals.net_units);
  const amountVnd = asNullableInt(raw.totals.amount_vnd);
  const unpricedLines = asInt(raw.totals.unpriced_lines);

  if (
    chargedWaybills === null ||
    chargedWaybills < 0 ||
    waived === null ||
    waived < 0 ||
    reinstated === null ||
    reinstated < 0 ||
    netUnits === null ||
    amountVnd === undefined ||
    unpricedLines === null ||
    unpricedLines < 0
  ) {
    return null;
  }

  if (netUnits !== chargedWaybills - waived + reinstated) return null;
  if (unpricedLines > 0 && amountVnd !== null) return null;

  if (!Array.isArray(raw.lines)) return null;
  const lines: UsageStatementLine[] = [];
  for (const item of raw.lines) {
    const decoded = decodeUsageStatementLine(item);
    if (!decoded) return null;
    lines.push(decoded);
  }

  return {
    period,
    timezone,
    period_start: periodStart,
    period_end: periodEnd,
    totals: {
      charged_waybills: chargedWaybills,
      waived,
      reinstated,
      net_units: netUnits,
      amount_vnd: amountVnd,
      unpriced_lines: unpricedLines,
    },
    lines,
  };
}

export function decodeBillingAdjustment(raw: unknown): BillingAdjustment | null {
  if (!isObject(raw) || !closed(raw, ADJUSTMENT_KEYS)) return null;

  const id = asNonEmptyString(raw.id);
  const billableEventId = asNonEmptyString(raw.billable_event_id);
  const waybill = asNonEmptyString(raw.waybill);
  const carrierAccountId = asNonEmptyString(raw.carrier_account_id);
  const kind = asNonEmptyString(raw.kind) as BillingAdjustment['kind'] | null;
  const units = raw.units === 1 || raw.units === -1 ? raw.units : null;
  const reasonCode = asNonEmptyString(raw.reason_code) as BillingAdjustment['reason_code'] | null;
  const createdBy = asNonEmptyString(raw.created_by);
  const createdAt = asNonEmptyString(raw.created_at);
  const chargeNetUnits =
    raw.charge_net_units === 0 || raw.charge_net_units === 1 ? raw.charge_net_units : null;

  if (
    !id ||
    !billableEventId ||
    !waybill ||
    !carrierAccountId ||
    !kind ||
    !ADJUSTMENT_KINDS.has(kind) ||
    units === null ||
    !reasonCode ||
    !REASON_CODES.has(reasonCode) ||
    !createdBy ||
    !createdAt ||
    chargeNetUnits === null
  ) {
    return null;
  }

  if (kind === 'WAIVER' && (units !== -1 || chargeNetUnits !== 0)) return null;
  if (kind === 'REINSTATEMENT' && (units !== 1 || chargeNetUnits !== 1)) return null;

  return {
    id,
    billable_event_id: billableEventId,
    waybill,
    carrier_account_id: carrierAccountId,
    kind,
    units,
    reason_code: reasonCode,
    created_by: createdBy,
    created_at: createdAt,
    charge_net_units: chargeNetUnits,
  };
}

async function readJsonSafe(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export interface UsageStatementResult {
  statement: UsageStatement;
  page: number;
  pageSize: number;
  total: number;
  correlationId: string | null;
}

export async function fetchUsageStatement(
  token: string,
  params: { period: string; page: number; pageSize: number },
  signal: AbortSignal
): Promise<UsageStatementResult> {
  if (storedSessionToken() !== token) {
    throw new UsageStatementError('stale-session', null);
  }
  const qs = new URLSearchParams({
    period: params.period,
    page: String(params.page),
    page_size: String(params.pageSize),
  });
  const reqId = clientRequestId();
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/billing/usage-statement?${qs.toString()}`, {
      method: 'GET',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'X-Correlation-Id': reqId,
      },
    });
  } catch {
    throw new UsageStatementError('unavailable', reqId);
  }

  const body = await readJsonSafe(response);
  const correlationId =
    readCorrelationId(body) ?? response.headers.get('x-correlation-id') ?? reqId;

  if (response.status === 401) throw new UsageStatementError('session', correlationId);
  if (response.status === 403) throw new UsageStatementError('forbidden', correlationId);
  if (response.status === 400) throw new UsageStatementError('validation', correlationId);
  if (response.status < 200 || response.status >= 300) {
    throw new UsageStatementError('unavailable', correlationId);
  }

  const statement = isObject(body) ? decodeUsageStatement(body.data) : null;
  const meta = isObject(body) && isObject(body.meta) ? body.meta : null;
  const page = meta ? asInt(meta.page) : null;
  const pageSize = meta ? asInt(meta.page_size) : null;
  const total = meta ? asInt(meta.total) : null;

  if (
    !statement ||
    page === null ||
    page < 1 ||
    pageSize === null ||
    pageSize < 1 ||
    total === null ||
    total < 0
  ) {
    throw new UsageStatementError('invalid', correlationId);
  }

  return {
    statement,
    page,
    pageSize,
    total,
    correlationId,
  };
}

export interface SubmitAdjustmentResult {
  adjustment: BillingAdjustment;
  replayed: boolean;
  correlationId: string | null;
}

export async function submitBillingAdjustment(
  token: string,
  input: BillingAdjustmentRequest,
  idempotencyKey: string,
  signal: AbortSignal
): Promise<SubmitAdjustmentResult> {
  if (storedSessionToken() !== token) {
    throw new BillingAdjustmentError('stale-session', null);
  }
  const reqId = clientRequestId();
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/api/v1/billing/adjustments`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
        'X-Correlation-Id': reqId,
      },
      body: JSON.stringify(input),
    });
  } catch {
    throw new BillingAdjustmentError('unavailable', reqId);
  }

  const body = await readJsonSafe(response);
  const correlationId =
    readCorrelationId(body) ?? response.headers.get('x-correlation-id') ?? reqId;

  if (response.status === 401) throw new BillingAdjustmentError('session', correlationId);
  if (response.status === 403) throw new BillingAdjustmentError('forbidden', correlationId);
  if (response.status === 404) throw new BillingAdjustmentError('not-found', correlationId);
  if (response.status === 409) {
    const code = readErrorCode(body);
    if (code === 'IDEMPOTENCY_CONFLICT') {
      throw new BillingAdjustmentError('idempotency-conflict', correlationId);
    }
    throw new BillingAdjustmentError('invalid-transition', correlationId);
  }
  if (response.status === 400 || response.status === 413) {
    throw new BillingAdjustmentError('validation', correlationId);
  }
  if (response.status !== 200 && response.status !== 201) {
    throw new BillingAdjustmentError('unavailable', correlationId);
  }

  const adjustment = isObject(body) ? decodeBillingAdjustment(body.data) : null;
  if (!adjustment) throw new BillingAdjustmentError('invalid', correlationId);

  return {
    adjustment,
    replayed: response.status === 200,
    correlationId,
  };
}

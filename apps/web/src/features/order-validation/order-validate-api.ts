import { sessionFetch as fetch } from '@/lib/session-transport';
import type { OrderValidation, OrderValidationIssue } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import { clientRequestId, closed, isObject } from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const ORDER_VALIDATE_PATH = '/api/v1/orders/validate';

export type OrderValidateFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'scope-forbidden'
  | 'bad-request'
  | 'unavailable'
  | 'invalid';

export class OrderValidateError extends Error {
  readonly kind: OrderValidateFailureKind;
  readonly correlationId: string | null;

  constructor(kind: OrderValidateFailureKind, correlationId: string | null) {
    super(orderValidateErrorMessage(kind));
    this.name = 'OrderValidateError';
    this.kind = kind;
    this.correlationId = correlationId;
  }
}

export function orderValidateErrorMessage(kind: OrderValidateFailureKind): string {
  switch (kind) {
    case 'session':
    case 'stale-session':
      return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.';
    case 'forbidden':
      return 'Bạn không có quyền kiểm tra hoặc tạo đơn hàng nguồn.';
    case 'scope-forbidden':
      return 'Kho hoặc chi nhánh bạn chọn nằm ngoài phạm vi ghi được cấp quyền.';
    case 'bad-request':
      return 'Yêu cầu kiểm tra đơn hàng không đúng định dạng hoặc vượt quá dung lượng cho phép.';
    case 'unavailable':
      return 'Máy chủ tạm thời bận. Dữ liệu bạn đã nhập vẫn được giữ nguyên — vui lòng thử lại.';
    case 'invalid':
      return 'Phản hồi kiểm tra đơn hàng từ máy chủ không đúng định dạng.';
  }
}

export interface OrderValidateDraft {
  sourceOrderCode: string;
  warehouseId: string;
  recipientName: string;
  recipientPhone: string;
  province: string;
  district: string;
  ward: string;
  street: string;
  itemName: string;
  itemQty: string;
  weightG: string;
  lengthCm: string;
  widthCm: string;
  heightCm: string;
  codVnd: string;
  feePayer: 'SENDER' | 'RECEIVER';
  prohibitedGoodsAcknowledged: boolean;
}

function parseOptionalInt(raw: string): number | undefined {
  const t = raw.trim();
  if (!t) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}

/** Build the validation payload preserving user entries so the API returns all issues at once. */
export function buildOrderValidatePayload(draft: OrderValidateDraft): Record<string, unknown> {
  const parcel: Record<string, unknown> = {};
  const w = parseOptionalInt(draft.weightG);
  if (w !== undefined) parcel.weight_g = w;
  const l = parseOptionalInt(draft.lengthCm);
  const wd = parseOptionalInt(draft.widthCm);
  const h = parseOptionalInt(draft.heightCm);
  if (l !== undefined) parcel.length_cm = l;
  if (wd !== undefined) parcel.width_cm = wd;
  if (h !== undefined) parcel.height_cm = h;

  const qty = parseOptionalInt(draft.itemQty);
  const cod = parseOptionalInt(draft.codVnd);

  return {
    source_order_code: draft.sourceOrderCode.trim(),
    ...(draft.warehouseId.trim() ? { warehouse_id: draft.warehouseId.trim() } : {}),
    recipient: {
      name: draft.recipientName.trim(),
      phone: draft.recipientPhone.trim(),
      address: {
        province: draft.province.trim(),
        district: draft.district.trim(),
        ward: draft.ward.trim(),
        street: draft.street.trim(),
      },
    },
    items: [
      {
        name: draft.itemName.trim(),
        quantity: qty ?? 0,
      },
    ],
    parcels: [parcel],
    cod_amount_vnd: cod ?? 0,
    shipping_fee_payer: draft.feePayer,
    prohibited_goods_acknowledged: draft.prohibitedGoodsAcknowledged,
  };
}

const ISSUE_KEYS = ['field', 'code', 'message'];
const VALIDATION_KEYS = ['valid', 'blocking', 'warnings'];

const isNonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

export function decodeOrderValidationIssue(raw: unknown): OrderValidationIssue | null {
  if (!isObject(raw) || !closed(raw, ISSUE_KEYS)) return null;
  if (!isNonEmpty(raw.field) || !isNonEmpty(raw.code) || !isNonEmpty(raw.message)) return null;
  return {
    field: raw.field,
    code: raw.code,
    message: raw.message,
  };
}

export function decodeOrderValidation(raw: unknown): OrderValidation | null {
  if (!isObject(raw) || !closed(raw, VALIDATION_KEYS)) return null;
  if (typeof raw.valid !== 'boolean') return null;
  if (!Array.isArray(raw.blocking) || !Array.isArray(raw.warnings)) return null;

  const blocking: OrderValidationIssue[] = [];
  for (const item of raw.blocking) {
    const decoded = decodeOrderValidationIssue(item);
    if (!decoded) return null;
    blocking.push(decoded);
  }

  const warnings: OrderValidationIssue[] = [];
  for (const item of raw.warnings) {
    const decoded = decodeOrderValidationIssue(item);
    if (!decoded) return null;
    warnings.push(decoded);
  }

  // D7 invariant: valid === (blocking.length === 0)
  if (raw.valid !== (blocking.length === 0)) return null;

  return { valid: raw.valid, blocking, warnings };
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

export async function validateSourceOrder(
  token: string,
  payload: Record<string, unknown>,
  signal: AbortSignal
): Promise<{ validation: OrderValidation; correlationId: string | null }> {
  if (storedSessionToken() !== token) {
    throw new OrderValidateError('stale-session', null);
  }
  const reqId = clientRequestId();
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${ORDER_VALIDATE_PATH}`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Correlation-Id': reqId,
      },
      body: JSON.stringify(payload),
    });
  } catch {
    throw new OrderValidateError('unavailable', reqId);
  }

  const body = await readJsonSafe(response);
  const correlationId =
    readCorrelationId(body) ?? response.headers.get('x-correlation-id') ?? reqId;

  if (response.status === 401) throw new OrderValidateError('session', correlationId);
  if (response.status === 403) {
    const code = readErrorCode(body);
    if (code === 'SCOPE_FORBIDDEN') throw new OrderValidateError('scope-forbidden', correlationId);
    throw new OrderValidateError('forbidden', correlationId);
  }
  if (response.status === 400 || response.status === 413 || response.status === 415) {
    throw new OrderValidateError('bad-request', correlationId);
  }
  if (response.status !== 200) throw new OrderValidateError('unavailable', correlationId);

  const validation = isObject(body) ? decodeOrderValidation(body.data) : null;
  if (!validation) throw new OrderValidateError('invalid', correlationId);

  return { validation, correlationId };
}

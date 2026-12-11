import { sessionFetch as fetch } from '@/lib/session-transport';
import type { ReturnScanInput, ReturnScanReceipt } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import { closed, clientRequestId, isObject, isUuid } from '@/features/cod-ledger/cod-ledger-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
export const RETURN_SCANS_PATH = '/api/v1/returns/scans';

const RECEIPT_KEYS = [
  'id',
  'shipment_id',
  'order_id',
  'waybill',
  'carrier_code',
  'status',
  'received_at',
  'received_by',
  'device_scanned_at',
];

const WAYBILL_PATTERN = /^[\x21-\x7E]{1,128}$/;

const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;

function isTimestamp(v: unknown): v is string {
  const m = typeof v === 'string' ? TIMESTAMP.exec(v) : null;
  if (!m) return false;
  const day = new Date(0);
  day.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}

export function normalizeWaybillInput(raw: string): string | null {
  const trimmed = raw.trim().toUpperCase();
  return WAYBILL_PATTERN.test(trimmed) ? trimmed : null;
}

export function isReturnScanReceipt(v: unknown): v is ReturnScanReceipt {
  return (
    isObject(v) &&
    closed(v, RECEIPT_KEYS) &&
    isUuid(v.id) &&
    isUuid(v.shipment_id) &&
    isUuid(v.order_id) &&
    typeof v.waybill === 'string' &&
    WAYBILL_PATTERN.test(v.waybill) &&
    typeof v.carrier_code === 'string' &&
    v.carrier_code.trim() !== '' &&
    v.status === 'SCANNED' &&
    isTimestamp(v.received_at) &&
    isUuid(v.received_by) &&
    (v.device_scanned_at === null || isTimestamp(v.device_scanned_at))
  );
}

export function decodeReturnScanReceipt(
  body: unknown
): { receipt: ReturnScanReceipt; correlationId: string } | null {
  if (
    !isObject(body) ||
    !closed(body, ['data', 'meta']) ||
    !isObject(body.meta) ||
    typeof body.meta.correlation_id !== 'string' ||
    body.meta.correlation_id.trim() === ''
  ) {
    return null;
  }
  if (!isReturnScanReceipt(body.data)) return null;
  return { receipt: body.data, correlationId: body.meta.correlation_id };
}

const metaId = (body: unknown) =>
  isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
    ? body.meta.correlation_id || null
    : null;

const errorObj = (body: unknown) => (isObject(body) && isObject(body.error) ? body.error : null);

export type ReturnScanFailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'not-found'
  | 'already-received'
  | 'not-expected'
  | 'conflict'
  | 'validation'
  | 'unavailable';

const SCAN_MESSAGES: Record<ReturnScanFailureKind, string> = {
  session: 'Phiên đăng nhập không còn hiệu lực.',
  'stale-session': 'Tab này đang dùng phiên cũ; một tab khác đã đăng nhập lại.',
  forbidden:
    'Vai trò hoặc phạm vi kho của bạn chưa được cấp quyền quét nhập hàng hoàn cho kiện này.',
  'not-found': 'Không tìm thấy mã vận đơn này trong cửa hàng hoặc phạm vi kho của bạn.',
  'already-received': 'Kiện hàng hoàn này đã được quét nhận trước đó; không tạo phiếu nhận trùng.',
  'not-expected': 'Vận đơn này chưa ở trạng thái đang chuyển hoàn hoặc đã hoàn.',
  conflict: 'Khoá chống trùng bị xung đột với mã vận đơn khác. Hãy quét lại.',
  validation: 'Mã vận đơn không hợp lệ (chỉ gồm 1–128 ký tự ASCII không chứa khoảng trắng).',
  unavailable: 'Chưa gửi được lượt quét lúc này. Bạn có thể bấm gửi lại an toàn.',
};

export class ReturnScanError extends Error {
  constructor(
    readonly kind: ReturnScanFailureKind,
    readonly correlationId: string | null,
    readonly existingReceiptId: string | null = null
  ) {
    super(SCAN_MESSAGES[kind]);
    this.name = 'ReturnScanError';
  }
}

export async function submitReturnScan(
  token: string,
  input: ReturnScanInput,
  idempotencyKey: string,
  signal: AbortSignal
): Promise<{ receipt: ReturnScanReceipt; correlationId: string }> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${RETURN_SCANS_PATH}`, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(input),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new ReturnScanError('unavailable', clientRequestId());
  }

  const header = response.headers.get('x-correlation-id');
  const body: unknown = await response.json().catch(() => null);
  const correlationId = metaId(body) || header || clientRequestId();

  if (response.status !== 201) {
    const err = errorObj(body);
    const code = typeof err?.code === 'string' ? err.code : null;
    const existingReceiptId = err && isUuid(err.receipt_id) ? (err.receipt_id as string) : null;
    let kind: ReturnScanFailureKind = 'unavailable';
    if (response.status === 401) {
      kind = storedSessionToken() === token ? 'session' : 'stale-session';
    } else if (response.status === 403) {
      kind = 'forbidden';
    } else if (response.status === 404) {
      kind = 'not-found';
    } else if (response.status === 400) {
      kind = 'validation';
    } else if (response.status === 409) {
      if (code === 'RETURN_ALREADY_RECEIVED') kind = 'already-received';
      else if (code === 'RETURN_NOT_EXPECTED') kind = 'not-expected';
      else kind = 'conflict';
    }
    throw new ReturnScanError(kind, correlationId, existingReceiptId);
  }

  const decoded = decodeReturnScanReceipt(body);
  if (!decoded) throw new ReturnScanError('unavailable', correlationId);
  return decoded;
}

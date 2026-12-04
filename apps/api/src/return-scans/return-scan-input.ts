import { createHash } from 'node:crypto';
import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { deviceTimeInWindow, parseDeviceTime } from './return-scan-device-time';

/** A carrier waybill as printed on the label: visible ASCII, no spaces, at most 128 characters. */
const WAYBILL = /^[\x21-\x7E]{1,128}$/;
const BODY_KEYS = new Set(['waybill', 'device_scanned_at']);

/** `device_scanned_at` is the device instant in UTC (`toISOString`), present only when sent (D9). */
export type ScanInput = { waybill: string; device_scanned_at?: string };
export type KeyedScan = { receipt_idempotency_key: string; receipt_request_hash: string };

function invalid(fields: CanonicalFieldError[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Thông tin quét hàng hoàn chưa hợp lệ',
    false,
    'FIX_FIELDS',
    fields
  );
}

/**
 * D3: the scan key is the offline queue's scan id, 16..128 code points with visible content. The
 * header value is never echoed.
 */
export function scanKey(key: unknown): string {
  if (typeof key === 'string' && key.trim() !== '') {
    const length = [...key].length;
    if (length >= 16 && length <= 128) return key;
  }
  return invalid([
    { field: 'Idempotency-Key', code: 'INVALID', message: 'Cần khóa từ 16 đến 128 ký tự' },
  ]);
}

/**
 * D2: the body is `{ "waybill": "<code>" }` plus an optional `device_scanned_at` (D9). The waybill is
 * matched upper-case, the form the shipments table stores; type is checked before any pattern, a
 * device time must fall within the server's window, and no submitted value is echoed.
 */
export function scanInput(body: unknown, now: Date = new Date()): ScanInput {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return invalid([{ field: 'body', code: 'INVALID', message: 'Phải là một đối tượng JSON' }]);
  const fields: CanonicalFieldError[] = Object.keys(body)
    .filter((key) => !BODY_KEYS.has(key))
    .map((field) => ({ field, code: 'UNKNOWN_FIELD', message: 'Trường không được hỗ trợ' }));
  const waybill = (body as Record<string, unknown>).waybill;
  if (typeof waybill !== 'string' || !WAYBILL.test(waybill))
    fields.push({
      field: 'waybill',
      code: 'INVALID',
      message: 'Mã vận đơn gồm 1 đến 128 ký tự ASCII, không có khoảng trắng',
    });
  const raw = (body as Record<string, unknown>).device_scanned_at;
  const device = raw === undefined ? null : parseDeviceTime(raw);
  if (raw !== undefined && (!device || !deviceTimeInWindow(device, now)))
    fields.push({
      field: 'device_scanned_at',
      code: 'INVALID',
      message:
        'Thời điểm quét trên thiết bị phải có múi giờ, trong 30 ngày qua, không quá 5 phút sau giờ máy chủ',
    });
  if (fields.length) invalid(fields);
  const input: ScanInput = { waybill: (waybill as string).toUpperCase() };
  // Only a sent device time joins the input, so a scan without it keeps its A1 request hash (D9).
  if (device) input.device_scanned_at = device.toISOString();
  return input;
}

/** The key plus a hash of the normalised request, so a replay with another waybill is a conflict. */
export function keyedScan(key: unknown, input: ScanInput): KeyedScan {
  return {
    receipt_idempotency_key: scanKey(key),
    receipt_request_hash: createHash('sha256').update(JSON.stringify(input)).digest('hex'),
  };
}

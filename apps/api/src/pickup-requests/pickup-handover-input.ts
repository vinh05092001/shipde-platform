import type { CanonicalFieldError } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { invalid, MAX_SHIPMENTS } from './pickup-request-input';

/** Vietnam has one offset (UTC+7) and no daylight saving. */
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const KEYS = new Set(['handed_over_shipment_ids']);

export type HandoverInput = { idempotency_key: string; handed_over_shipment_ids: string[] };

/**
 * Parses POST /pickup-requests/{id}/handover and its Idempotency-Key (FEAT-PUP-02 D3). Every
 * structural error is listed in one 400. The list may be empty (the courier took nothing); ids keep
 * the submitted order so field errors name their index, are lower-cased, and a repeat is an error.
 * An unknown property is reported against `body` without its name.
 */
export function handoverInput(raw: unknown, key: unknown): HandoverInput {
  const errors: CanonicalFieldError[] = [];
  const fail = (field: string, message: string, code = 'INVALID') =>
    errors.push({ field, code, message });
  const idempotency_key = typeof key === 'string' ? key : '';
  const length = [...idempotency_key].length;
  if (!idempotency_key.trim() || length < 16 || length > 128)
    fail('Idempotency-Key', 'Cần khóa từ 16 đến 128 ký tự');
  const ids: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('body', 'Phải là một đối tượng JSON');
    invalid(errors);
  }
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some((k) => !KEYS.has(k)))
    fail('body', 'Có trường không được hỗ trợ', 'UNKNOWN_FIELD');
  const list = body.handed_over_shipment_ids;
  if (!Array.isArray(list) || list.length > MAX_SHIPMENTS) {
    fail('handed_over_shipment_ids', `Chọn từ 0 đến ${MAX_SHIPMENTS} vận đơn`);
  } else {
    list.forEach((id: unknown, i) => {
      const field = `handed_over_shipment_ids[${i}]`;
      if (!isUuid(id)) return void fail(field, 'Phải là UUID');
      const lower = id.toLowerCase();
      if (ids.includes(lower)) return void fail(field, 'Vận đơn bị lặp', 'DUPLICATE');
      ids.push(lower);
    });
  }
  if (errors.length) invalid(errors);
  return { idempotency_key, handed_over_shipment_ids: ids };
}

/** The identity of a handover for the Idempotency-Key: the request and the handed-over set. */
export function handoverIdentity(pickup_request_id: string, ids: string[]): string {
  return JSON.stringify({ pickup_request_id, handed_over_shipment_ids: [...ids].sort() });
}

/** D4: a handover is recorded from 00:00 of the pickup date in Vietnam; `now` is the DB clock. */
export function handoverDue(pickup_date: Date, now: Date): boolean {
  return pickup_date.getTime() - VN_OFFSET_MS <= now.getTime();
}

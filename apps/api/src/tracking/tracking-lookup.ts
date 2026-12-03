import { CARRIER_BOUNDARY_ALIASES, type CarrierCode } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { MAX_EVENTS } from './tracking-view';

/** D9: an events page holds this many events unless `limit` asks for fewer (at most MAX_EVENTS). */
export const DEFAULT_PAGE_SIZE = 50;
/** `shipments.tracking_code` is VarChar(128), stored upper case without spaces. */
const WAYBILL = /^[A-Z0-9][A-Z0-9._-]{0,127}$/;
const LIMIT = /^[1-9]\d{0,2}$/;

function invalid(field: string, code: string, message: string): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Tham số không hợp lệ',
    false,
    undefined,
    [{ field, code, message }]
  );
}

/**
 * D8: a typed or scanned waybill in the stored form: NFC, every whitespace removed, upper case.
 * Anything that cannot be a stored code (empty, too long, other characters) is null, which the
 * service answers with the same audited 404 as an unknown code.
 */
export function normalizeWaybill(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.normalize('NFC').replace(/\s+/gu, '').toUpperCase();
  return WAYBILL.test(code) ? code : null;
}

/**
 * D8: the optional `carrier` filter accepts the shared boundary aliases (VTP, JT_EXPRESS, ...) in
 * any case, checked with Object.hasOwn so a prototype key never resolves. Absent means any carrier;
 * a repeated or unknown value is 400.
 */
export function trackingCarrier(raw: unknown): CarrierCode | undefined {
  if (raw === undefined) return undefined;
  const key = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!Object.hasOwn(CARRIER_BOUNDARY_ALIASES, key))
    return invalid('carrier', 'UNKNOWN_CARRIER', 'Hãng vận chuyển không được hỗ trợ');
  return CARRIER_BOUNDARY_ALIASES[key];
}

export type EventPage = { before: string | null; limit: number };

/**
 * D9: `before` is the id of the oldest event the reader already holds (UUID); `limit` is a decimal
 * 1..MAX_EVENTS without sign or leading zero. Repeated parameters arrive as arrays and are refused.
 */
export function eventPage(query: Record<string, unknown>): EventPage {
  const { before, limit } = query;
  if (before !== undefined && !isUuid(before))
    invalid('before', 'INVALID_CURSOR', 'Phải là mã sự kiện (UUID)');
  if (
    limit !== undefined &&
    !(typeof limit === 'string' && LIMIT.test(limit) && +limit <= MAX_EVENTS)
  )
    invalid('limit', 'OUT_OF_RANGE', `Phải là số nguyên từ 1 đến ${MAX_EVENTS}`);
  return {
    before: before === undefined ? null : (before as string).toLowerCase(),
    limit: limit === undefined ? DEFAULT_PAGE_SIZE : Number(limit),
  };
}

/** The cursor names no event of this shipment (foreign, deleted or invented): 400, never a leak. */
export function unknownCursor(): never {
  return invalid('before', 'UNKNOWN_CURSOR', 'Không có sự kiện này trong hành trình');
}

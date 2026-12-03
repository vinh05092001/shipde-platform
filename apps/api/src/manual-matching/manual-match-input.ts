import { CanonicalApiException } from '../auth/auth.service';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** D5: a reason is 3 to 500 code points after trimming. */
export const REASON_MIN = 3;
export const REASON_MAX = 500;
/**
 * D5: every Unicode control character (\p{Cc}: C0, DEL and C1 U+0080–U+009F, NEL included) except
 * tab and the LF/CR line breaks, so CRLF text is accepted.
 */
const CONTROL = /(?![\t\n\r])\p{Cc}/u;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

type Field = { field: string; code: string; message: string };

export interface LinkInput {
  shipment_id: string;
  reason: string;
}

export interface UnlinkInput {
  reason: string;
}

function invalid(fields: Field[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu khớp thủ công không hợp lệ',
    false,
    undefined,
    fields
  );
}

/** The canonical 404 for a line or match that is missing, foreign, out of scope or malformed. */
export function notFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy dòng bảng kê');
}

/** A path id that is not a UUID is answered like an unknown id (D8). */
export function pathId(id: unknown): string {
  if (typeof id !== 'string' || !UUID.test(id)) notFound();
  return id.toLowerCase();
}

function record(body: unknown, keys: readonly string[], fields: Field[]) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    invalid([{ field: 'body', code: 'INVALID_TYPE', message: 'Cần một đối tượng JSON' }]);
  }
  const rec = body as Record<string, unknown>;
  if (Object.keys(rec).some((k) => !keys.includes(k))) {
    fields.push({ field: 'body', code: 'UNKNOWN_FIELD', message: 'Có trường không được hỗ trợ' });
  }
  return rec;
}

/**
 * D5: NFC, trimmed, 3–500 code points; control characters (tab, LF and CR allowed) and lone
 * surrogates are checked on the raw value. The value is never echoed in an error.
 */
function reason(value: unknown, fields: Field[]): string {
  if (typeof value !== 'string') {
    fields.push({ field: 'reason', code: 'REQUIRED', message: 'Cần lý do' });
    return '';
  }
  const text = value.normalize('NFC').trim();
  const length = [...text].length;
  if (CONTROL.test(value) || LONE_SURROGATE.test(value)) {
    fields.push({ field: 'reason', code: 'INVALID_CONTENT', message: 'Lý do không hợp lệ' });
  } else if (length < REASON_MIN || length > REASON_MAX) {
    fields.push({ field: 'reason', code: 'INVALID_LENGTH', message: 'Lý do 3–500 ký tự' });
  }
  return text;
}

/** Strict body of `POST /carrier-statement-lines/{line_id}/matches`. */
export function linkInput(body: unknown): LinkInput {
  const fields: Field[] = [];
  const rec = record(body, ['shipment_id', 'reason'], fields);
  const shipment = rec.shipment_id;
  if (typeof shipment !== 'string' || !UUID.test(shipment)) {
    fields.push({ field: 'shipment_id', code: 'INVALID_FORMAT', message: 'Cần mã UUID' });
  }
  const text = reason(rec.reason, fields);
  if (fields.length) invalid(fields);
  return { shipment_id: (shipment as string).toLowerCase(), reason: text };
}

/** Strict body of `POST /carrier-statement-line-matches/{match_id}/unlink`. */
export function unlinkInput(body: unknown): UnlinkInput {
  const fields: Field[] = [];
  const rec = record(body, ['reason'], fields);
  const text = reason(rec.reason, fields);
  if (fields.length) invalid(fields);
  return { reason: text };
}

/** The shipment named in the body is not a candidate: same answer whatever the cause (D3). */
export function shipmentNotFound(): never {
  invalid([{ field: 'shipment_id', code: 'NOT_FOUND', message: 'Không tìm thấy vận đơn phù hợp' }]);
}

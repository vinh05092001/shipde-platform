import { createHash } from 'node:crypto';
import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { manualOrderInput, type ManualOrderInput } from './order-input';

/** OMS/POS systems an order may be ingested from. MANUAL orders use POST /orders (FEAT-SRC-01). */
export const INGEST_SOURCES = ['PANCAKE', 'HARAVAN', 'SAPO', 'KIOTVIET'] as const;
export type IngestSource = (typeof INGEST_SOURCES)[number];
/** How a batch reached the API. FEAT-IMP-01 adds FILE (with its source file and row) later. */
export type IngestChannel = 'API';
export const INGEST_MAX_ROWS = 100;
/** Version of the row-to-order mapping recorded in lineage; bump it when the mapping changes. */
export const MAPPING_VERSION = 'src-02.a1';
/** OMS ids are opaque but printable: visible ASCII only, so no blank, padded or control value. */
const EXTERNAL_ID = /^[\x21-\x7e]+$/;
/** An unknown key is named by its containing object, never echoed: it may hold personal data. */
const UNKNOWN_FIELD = 'Có trường không được hỗ trợ';

export type RowError = {
  code: string;
  status: number;
  message: string;
  fields: CanonicalFieldError[];
};
export type ValidRow = {
  row_no: number;
  external_order_id: string;
  input: ManualOrderInput;
  payload_hash: string;
};
export type InvalidRow = { row_no: number; external_order_id: string | null; error: RowError };
export type ParsedRow = ValidRow | InvalidRow;
/** The seam a file import feeds: rows already parsed, plus where they came from. */
export type IngestBatch = {
  source_system: IngestSource;
  channel: IngestChannel;
  rows: ParsedRow[];
};

function invalidRequest(fields: CanonicalFieldError[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Lô đơn hàng chưa hợp lệ',
    false,
    'Sửa các trường được đánh dấu rồi gửi lại',
    fields
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Same order, same hash: the parsed input (so key order and padding outside the address do not count),
 * in Unicode NFC (so a composed and a decomposed "ế" are one payload). Nothing is trimmed here.
 */
export function payloadHash(input: ManualOrderInput): string {
  return createHash('sha256').update(JSON.stringify(input).normalize('NFC')).digest('hex');
}

function externalId(value: unknown): string | null {
  if (typeof value !== 'string' || [...value].length > 128 || !EXTERNAL_ID.test(value)) return null;
  return value;
}

/** One row: its own errors stay on the row, so other rows of the batch still go through. */
function parseRow(raw: unknown, i: number): ParsedRow {
  const at = `orders[${i}]`;
  const row_no = i + 1;
  const fields: CanonicalFieldError[] = [];
  const row = isObject(raw) ? raw : {};
  if (!isObject(raw)) fields.push({ field: at, code: 'INVALID', message: 'Phải là một đối tượng' });
  if (Object.keys(row).some((k) => k !== 'external_order_id' && k !== 'order'))
    fields.push({ field: at, code: 'UNKNOWN_FIELD', message: UNKNOWN_FIELD });
  const external_order_id = externalId(row.external_order_id);
  if (external_order_id === null)
    fields.push({
      field: `${at}.external_order_id`,
      code: 'INVALID',
      message: 'Cần mã đơn nguồn từ 1 đến 128 ký tự in được, không khoảng trắng',
    });
  let input: ManualOrderInput | null = null;
  if (!isObject(row.order))
    fields.push({ field: `${at}.order`, code: 'INVALID', message: 'Phải là một đối tượng' });
  else
    try {
      // FEAT-ADR-01 D12.5: an OMS row has no user who confirmed a candidate. The raw row is checked,
      // because parsing drops a null choice: carrying the key at all, even as null, is refused.
      const address = row.order.address;
      if (isObject(address) && Object.hasOwn(address, 'canonical'))
        fields.push({
          field: `${at}.order.address.canonical`,
          code: 'UNKNOWN_FIELD',
          message: 'Đơn nhập từ OMS không nhận địa chỉ đã xác nhận',
        });
      input = manualOrderInput(row.order);
    } catch (error) {
      if (!(error instanceof CanonicalApiException)) throw error;
      for (const f of error.fields ?? []) {
        // The key itself is already refused above; its value is not checked again.
        if (f.field === 'address.canonical' || f.field.startsWith('address.canonical.')) continue;
        fields.push({ ...f, field: f.field === 'body' ? `${at}.order` : `${at}.order.${f.field}` });
      }
    }
  if (fields.length || !input || external_order_id === null) {
    const message = 'Dòng đơn hàng chưa hợp lệ';
    return {
      row_no,
      external_order_id,
      error: { code: 'VALIDATION_ERROR', status: 400, message, fields },
    };
  }
  return { row_no, external_order_id, input, payload_hash: payloadHash(input) };
}

/**
 * Parses POST /orders/ingestions. A malformed envelope (unknown source, no rows, too many rows) rejects
 * the request; a malformed row only rejects that row.
 */
export function parseIngestBatch(raw: unknown): IngestBatch {
  if (!isObject(raw))
    invalidRequest([{ field: 'body', code: 'INVALID', message: 'Phải là một đối tượng' }]);
  const fields: CanonicalFieldError[] = [];
  if (Object.keys(raw).some((k) => k !== 'source_system' && k !== 'orders'))
    fields.push({ field: 'body', code: 'UNKNOWN_FIELD', message: UNKNOWN_FIELD });
  const source_system = INGEST_SOURCES.find((source) => source === raw.source_system);
  if (!source_system)
    fields.push({ field: 'source_system', code: 'INVALID', message: INGEST_SOURCES.join(', ') });
  const orders = Array.isArray(raw.orders) ? raw.orders : [];
  if (orders.length < 1 || orders.length > INGEST_MAX_ROWS)
    fields.push({
      field: 'orders',
      code: 'INVALID',
      message: `Cần từ 1 đến ${INGEST_MAX_ROWS} đơn`,
    });
  if (fields.length || !source_system) invalidRequest(fields);
  return { source_system, channel: 'API', rows: orders.map(parseRow) };
}

export function isValidRow(row: ParsedRow): row is ValidRow {
  return !('error' in row);
}

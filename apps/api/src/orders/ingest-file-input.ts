import type { CanonicalFieldError } from '../auth/auth.service';
import {
  ingestEnvelope,
  invalidRequest,
  invalidRow,
  isObject,
  isValidRow,
  parseRow,
  type IngestBatch,
  type ParsedRow,
} from './ingest-input';

/** FEAT-IMP-03 D5: a source file holds at most 50 000 records after its header (D13). */
export const SOURCE_ROW_MAX = 50_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A data-record number: a whole number from 1 to SOURCE_ROW_MAX, never a string or a fraction. */
function sourceRow(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return null;
  return value >= 1 && value <= SOURCE_ROW_MAX ? value : null;
}

/** Adds the file row number to a parsed row; its own error joins the row's other field errors. */
function withSourceRow(row: ParsedRow, source_row: number | null, fields: CanonicalFieldError[]) {
  if (isValidRow(row) && !fields.length) return { ...row, source_row };
  const own = isValidRow(row) ? [] : row.error.fields;
  return invalidRow(row.row_no, source_row, row.external_order_id, [...own, ...fields]);
}

/**
 * Parses POST /orders/ingestions/files (FEAT-SRC-02 A3, D11): the A1 envelope plus the raw file id, and
 * the A1 row plus its data-record number in that file. A missing or non-string file id rejects the
 * request (400); a string that cannot be an id goes on as null, so the route answers the same 404 as for
 * a foreign file, after the permission checks. A row number repeated in the batch rejects the later
 * rows, so one file row can never become two orders (D13).
 */
export function parseFileIngestBatch(raw: unknown): IngestBatch {
  const { body, source_system, orders, fields } = ingestEnvelope(raw, ['raw_import_id']);
  const id = body.raw_import_id;
  if (typeof id !== 'string')
    fields.push({ field: 'raw_import_id', code: 'REQUIRED', message: 'Cần mã tệp nguồn' });
  if (fields.length || !source_system || typeof id !== 'string') invalidRequest(fields);
  const seen = new Set<number>();
  const rows = orders.map((item, i) => {
    const value = sourceRow(isObject(item) ? item.source_row : undefined);
    const field = `orders[${i}].source_row`;
    const errors: CanonicalFieldError[] = [];
    if (value === null)
      errors.push({
        field,
        code: 'INVALID',
        message: `Cần số dòng dữ liệu từ 1 đến ${SOURCE_ROW_MAX}`,
      });
    else if (seen.has(value))
      errors.push({ field, code: 'DUPLICATE', message: 'Dòng tệp này đã có trong lô' });
    if (value !== null) seen.add(value);
    return withSourceRow(parseRow(item, i, ['source_row']), value, errors);
  });
  const raw_source_file_id = UUID.test(id) ? id.toLowerCase() : null;
  return { source_system, channel: 'FILE', file: { raw_source_file_id }, rows };
}

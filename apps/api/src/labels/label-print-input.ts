import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';

/** D3: the FEAT-WH-01 paper sizes and resolutions; the migration CHECKs list the same values. */
export const PAPER_SIZES = ['A6', 'A5', 'A4', 'K80'] as const;
export const DPIS = [203, 300] as const;
/** D2: one request prints at most this many labels (one bulk print of a pickup batch). */
export const MAX_PRINT_BATCH = 50;

export type PaperSize = (typeof PAPER_SIZES)[number];
export type Dpi = (typeof DPIS)[number];
export type PaperSizeSource = 'REQUEST' | 'WAREHOUSE' | 'DEFAULT';
export type PrintInput = { shipment_ids: string[]; paper_size?: PaperSize };
type Field = { field: string; code: string; message: string };

const KEYS = new Set(['shipment_ids', 'paper_size']);

function invalid(fields: Field[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Yêu cầu in nhãn không hợp lệ',
    false,
    undefined,
    fields
  );
}

function isPaperSize(value: unknown): value is PaperSize {
  return typeof value === 'string' && (PAPER_SIZES as readonly string[]).includes(value);
}

/**
 * D2: `{ shipment_ids, paper_size? }`, strictly. Ids are canonical UUIDs (any case, compared
 * lower-case), 1..50, without repeats; no other key is accepted. Submitted values are never echoed.
 */
export function printInput(body: unknown): PrintInput {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    invalid([{ field: 'body', code: 'REQUIRED', message: 'Cần nội dung JSON dạng đối tượng' }]);
  const record = body as Record<string, unknown>;
  if (Object.keys(record).some((key) => !KEYS.has(key)))
    invalid([{ field: 'body', code: 'UNKNOWN_FIELD', message: 'Nội dung có trường không hỗ trợ' }]);
  const ids = record.shipment_ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_PRINT_BATCH)
    invalid([
      {
        field: 'shipment_ids',
        code: 'INVALID_LENGTH',
        message: `Chọn từ 1 đến ${MAX_PRINT_BATCH} vận đơn`,
      },
    ]);
  const fields: Field[] = [];
  const seen = new Set<string>();
  const shipment_ids = ids.map((id: unknown, index) => {
    const field = `shipment_ids[${index}]`;
    if (!isUuid(id)) {
      fields.push({ field, code: 'INVALID_FORMAT', message: 'Mã vận đơn không hợp lệ' });
      return '';
    }
    const lower = id.toLowerCase();
    if (seen.has(lower))
      fields.push({ field, code: 'DUPLICATE', message: 'Vận đơn bị chọn hai lần' });
    seen.add(lower);
    return lower;
  });
  const hasPaper = Object.hasOwn(record, 'paper_size');
  if (hasPaper && !isPaperSize(record.paper_size))
    fields.push({ field: 'paper_size', code: 'INVALID_ENUM', message: 'Khổ giấy không hỗ trợ' });
  if (fields.length) invalid(fields);
  return hasPaper ? { shipment_ids, paper_size: record.paper_size as PaperSize } : { shipment_ids };
}

/**
 * D3: the size the request names, else the sender warehouse's printer default (FEAT-WH-01), else
 * A6 at 203 dpi when a stored default is outside the supported lists.
 */
export function printSettings(
  requested: PaperSize | undefined,
  warehouse: { printer_paper_size: string; printer_dpi: number; printer_name: string | null }
) {
  const stored = isPaperSize(warehouse.printer_paper_size) ? warehouse.printer_paper_size : null;
  const source: PaperSizeSource = requested ? 'REQUEST' : stored ? 'WAREHOUSE' : 'DEFAULT';
  const dpi: Dpi = warehouse.printer_dpi === 300 ? 300 : 203;
  return {
    paper_size: requested ?? stored ?? ('A6' as PaperSize),
    paper_size_source: source,
    dpi,
    // An empty stored name is no printer preference.
    printer_name: warehouse.printer_name || null,
  };
}

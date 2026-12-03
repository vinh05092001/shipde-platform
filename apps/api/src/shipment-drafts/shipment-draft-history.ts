import type { ShipmentDraftVersion } from '@prisma/client';
import type { ShipmentDraftVersion as ShipmentDraftVersionView } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { versionContent } from './shipment-draft-access';

/** Paging of a draft's version history (D11): page 1..100000, page_size 1..200, default 50. */
export const HISTORY_PAGE_MAX = 100_000;
export const HISTORY_PAGE_SIZE_MAX = 200;
export const HISTORY_PAGE_SIZE_DEFAULT = 50;
/** A decimal integer without sign or leading zero; anything else (arrays, `01`, `1e2`) is refused. */
const DECIMAL = /^[1-9][0-9]{0,5}$/;

function positive(raw: unknown, fallback: number, max: number, field: string, errors: string[]) {
  if (raw === undefined) return fallback;
  const n = typeof raw === 'string' && DECIMAL.test(raw) ? Number(raw) : 0;
  if (n >= 1 && n <= max) return n;
  errors.push(field);
  return fallback;
}

/** Reads `page` and `page_size`; every invalid one is reported in one 400 (no value is echoed). */
export function historyPage(page: unknown, pageSize: unknown) {
  const errors: string[] = [];
  const out = {
    page: positive(page, 1, HISTORY_PAGE_MAX, 'page', errors),
    page_size: positive(
      pageSize,
      HISTORY_PAGE_SIZE_DEFAULT,
      HISTORY_PAGE_SIZE_MAX,
      'page_size',
      errors
    ),
  };
  if (errors.length)
    throw new CanonicalApiException(
      400,
      'VALIDATION_ERROR',
      'Tham số phân trang không hợp lệ',
      false,
      'FIX_FIELDS',
      errors.map((field) => ({ field, code: 'INVALID', message: 'Phải là số nguyên dương' }))
    );
  return out;
}

/**
 * Money is stored as BIGINT and read back as a JSON number. The table CHECKs keep it inside
 * 0..MAX_SAFE_INTEGER; a row outside that range is a data fault and fails the request closed
 * (the filter's 503) instead of returning a rounded amount.
 */
export function safeVnd(value: bigint): void {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER))
    throw new RangeError('shipment draft amount outside the safe integer range');
}

/** One saved version as the history lists it: its number, full content, author and time. */
export function versionView(row: ShipmentDraftVersion): ShipmentDraftVersionView {
  safeVnd(row.declared_value_vnd);
  safeVnd(row.cod_vnd);
  return {
    version: row.version,
    ...versionContent(row),
    created_by: row.created_by,
    created_at: row.created_at.toISOString(),
  };
}

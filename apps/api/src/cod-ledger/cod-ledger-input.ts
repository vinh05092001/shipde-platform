import type { CarrierCodeEnum } from '@prisma/client';
import { normalizeCarrierCode } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { dashboardQuery } from '../cod-dashboard/cod-dashboard-input';

const CARRIERS: readonly CarrierCodeEnum[] = ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'];
const KEYS = new Map([
  ['carrier_code', true],
  ['page', true],
  ['page_size', true],
  ['from', true],
  ['to', true],
]);

/** D18: inclusive Vietnam dates and the half-open delivery instants [start, end) they cover. */
export type LedgerPeriod = { from: string; to: string; start: Date; end: Date };

export type LedgerQuery = {
  carrier_code?: CarrierCodeEnum;
  page: number;
  page_size: number;
  period?: LedgerPeriod;
};

/**
 * D18: `from`/`to` follow FEAT-DASH-04 D4 through its own parser, so the ledger and the dashboard
 * read the same window (defaults, 92-day limit, field-named 400 without echo). Neither key: no period.
 */
function period(query: Record<string, unknown>, now: Date): LedgerPeriod | undefined {
  if (query.from === undefined && query.to === undefined) return undefined;
  const { from, to, start, end } = dashboardQuery({ from: query.from, to: query.to }, now);
  return { from, to, start, end };
}

// Field names only: submitted values never enter an error body.
function invalid(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Tham số sổ COD không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

function positive(raw: unknown, fallback: number, max: number, field: string) {
  if (raw === undefined) return fallback;
  // Type first: a repeated parameter arrives as an array and never reaches the pattern.
  const n = typeof raw === 'string' && /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : 0;
  if (n < 1 || n > max) invalid(field);
  return n;
}

/** Closed key set; page/page_size follow the shared convention (default 50, max 100000 and 200). */
export function ledgerQuery(query: Record<string, unknown>, now = new Date()): LedgerQuery {
  const unknownKey = Object.keys(query).find((key) => !KEYS.has(key));
  if (unknownKey !== undefined) invalid('query', 'UNKNOWN_FIELD');
  // Legacy aliases (VTP, JT_EXPRESS) normalize at the boundary like every CarrierCode input; the
  // membership check also refuses inherited keys the shared alias map would otherwise return.
  const raw = query.carrier_code;
  const carrier = raw === undefined ? undefined : normalizeCarrierCode(raw as string);
  if (raw !== undefined && !(CARRIERS as readonly unknown[]).includes(carrier))
    invalid('carrier_code');
  const range = period(query, now);
  return {
    carrier_code: carrier as CarrierCodeEnum | undefined,
    page: positive(query.page, 1, 100000, 'page'),
    page_size: positive(query.page_size, 50, 200, 'page_size'),
    ...(range ? { period: range } : {}),
  };
}

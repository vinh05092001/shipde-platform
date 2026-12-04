import type { FindingCasePeriods } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';

/** FEAT-CAS-04 D2: a settlement period is one calendar month, written `YYYY-MM`. */
const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
/** Vietnam keeps one fixed offset, UTC+7, with no daylight saving. */
const VN_OFFSET_MS = 7 * 3600 * 1000;

export const PERIOD_SELECT = { period: true, carried_by: true, carried_at: true } as const;
export const CASE_PERIOD_CASE_SELECT = { id: true, discrepancy_id: true, opened_at: true } as const;

export type PeriodRow = { period: string; carried_by: string; carried_at: Date };
export type PeriodCaseRow = { id: string; discrepancy_id: string; opened_at: Date };

function invalid(code: string, message: string): never {
  throw new CanonicalApiException(400, 'VALIDATION_ERROR', message, false, undefined, [
    { field: 'period', code, message },
  ]);
}

/** The Vietnam calendar month of an instant. */
export function vnMonth(at: Date): string {
  return new Date(at.getTime() + VN_OFFSET_MS).toISOString().slice(0, 7);
}

export function nextMonth(period: string): string {
  const year = Number(period.slice(0, 4));
  const month = Number(period.slice(5, 7));
  if (month === 12) return `${String(year + 1).padStart(4, '0')}-01`;
  return `${period.slice(0, 4)}-${String(month + 1).padStart(2, '0')}`;
}

/** D2: a type-checked `YYYY-MM` month or 400 INVALID_FORMAT. The value is never echoed. */
export function parsePeriod(raw: unknown): string {
  if (typeof raw !== 'string' || raw.length !== 7 || !PERIOD.test(raw))
    return invalid('INVALID_FORMAT', 'Kỳ phải có dạng YYYY-MM');
  return raw;
}

/**
 * D3: a case is carried forward, never back: the period must come after the month the case was
 * opened in (its origin period) and may be at most the month after the current Vietnam month.
 * `YYYY-MM` strings of four-digit years order the same as the months they name.
 */
export function checkWindow(period: string, origin: string, now: Date): void {
  if (period <= origin) invalid('NOT_AFTER_ORIGIN', 'Kỳ chuyển tiếp phải sau kỳ mở hồ sơ');
  if (period > nextMonth(vnMonth(now)))
    invalid('TOO_FAR_AHEAD', 'Chỉ chuyển tiếp tới kỳ hiện tại hoặc kỳ kế tiếp');
}

/** D5: the case's origin period and every period it was carried into, oldest first. */
export function periodsView(row: PeriodCaseRow, links: PeriodRow[]): FindingCasePeriods {
  return {
    case_id: row.id,
    finding_id: row.discrepancy_id,
    origin_period: vnMonth(row.opened_at),
    periods: links.map((l) => ({
      period: l.period,
      carried_by: l.carried_by,
      carried_at: l.carried_at.toISOString(),
    })),
  };
}

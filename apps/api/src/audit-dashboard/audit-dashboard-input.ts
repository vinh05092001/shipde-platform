import type { CarrierCodeEnum, DiscrepancyStatusEnum } from '@prisma/client';
import {
  type AuditDiscrepancyType,
  type AuditFindingStatus,
  normalizeCarrierCode,
} from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { dashboardQuery as parseCodWindow } from '../cod-dashboard/cod-dashboard-input';
import { DISCREPANCY_TYPES } from './audit-dashboard-view';

const CARRIERS: readonly CarrierCodeEnum[] = ['GHN', 'GHTK', 'VIETTEL_POST', 'JT'];
const STATUSES: readonly AuditFindingStatus[] = [
  'OPEN',
  'CONFIRMED',
  'DISPUTED',
  'WAIVED',
  'CARRIED_FORWARD',
  'RESOLVED',
];

const SUMMARY_KEYS = new Set(['from', 'to', 'carrier_code']);
const FINDINGS_KEYS = new Set([
  'from',
  'to',
  'carrier_code',
  'type',
  'status',
  'page',
  'page_size',
]);

type Field = { field: string; code: string; message: string };

/** D10: inclusive Vietnam calendar dates and half-open instant range [start, end). */
export type AuditPeriodWindow = {
  from: string;
  to: string;
  start: Date;
  end: Date;
};

export type AuditDashboardSummaryQuery = {
  period?: AuditPeriodWindow;
  carrier_code?: CarrierCodeEnum;
};

export type AuditDashboardFindingsQuery = AuditDashboardSummaryQuery & {
  type?: AuditDiscrepancyType;
  status?: DiscrepancyStatusEnum;
  page: number;
  page_size: number;
};

function invalid(fields: Field[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Tham số bảng kiểm toán không hợp lệ',
    false,
    undefined,
    fields
  );
}

/**
 * UTC midnight Date for a strict `YYYY-MM-DD` date string (0000-9999 safe via `setUTCFullYear`).
 * Used for Prisma `@db.Date` comparisons (`CarrierStatement.period_start`/`period_end`).
 */
export function utcMidnight(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number);
  const out = new Date(0);
  out.setUTCFullYear(y, m - 1, d);
  return out;
}

function parseCarrier(raw: unknown): CarrierCodeEnum | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') return undefined;
  const normalized = normalizeCarrierCode(raw);
  return (CARRIERS as readonly unknown[]).includes(normalized)
    ? (normalized as CarrierCodeEnum)
    : undefined;
}

/**
 * D10: reuses FEAT-DASH-04 D4's Vietnam calendar-day parser when either `from` or `to` is sent.
 * Neither key: no period filter (preserves A1 unfiltered summary).
 */
function parsePeriod(
  query: Record<string, unknown>,
  now: Date
): { period?: AuditPeriodWindow; fields: Field[] } {
  if (query.from === undefined && query.to === undefined) return { fields: [] };
  try {
    const parsed = parseCodWindow({ from: query.from, to: query.to }, now);
    return {
      period: {
        from: parsed.from,
        to: parsed.to,
        start: parsed.start,
        end: parsed.end,
      },
      fields: [],
    };
  } catch (err) {
    if (err instanceof CanonicalApiException && err.getStatus() === 400) {
      const payload = err.getResponse() as { error?: { fields?: Field[] } };
      return {
        fields: payload.error?.fields ?? [
          { field: 'from', code: 'INVALID_DATE', message: 'Dùng ngày dạng YYYY-MM-DD' },
        ],
      };
    }
    throw err;
  }
}

function parsePositiveInt(
  raw: unknown,
  fallback: number,
  max: number,
  field: string,
  fields: Field[]
): number {
  if (raw === undefined) return fallback;
  const n = typeof raw === 'string' && /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : 0;
  if (n < 1 || n > max) {
    fields.push({ field, code: 'INVALID_VALUE', message: 'Kiểm tra trường này' });
    return fallback;
  }
  return n;
}

/**
 * D10: closed key set for `GET /api/v1/audit-dashboard` (`from`, `to`, `carrier_code`).
 * Empty query returns `{}` so A1 callers keep the exact unfiltered summary.
 */
export function dashboardSummaryQuery(
  query: Record<string, unknown>,
  now = new Date()
): AuditDashboardSummaryQuery {
  const fields: Field[] = [];
  if (Object.keys(query).some((k) => !SUMMARY_KEYS.has(k))) {
    fields.push({
      field: 'query',
      code: 'UNKNOWN_FIELD',
      message: 'Kiểm tra trường này',
    });
  }
  const carrier = parseCarrier(query.carrier_code);
  if (query.carrier_code !== undefined && !carrier) {
    fields.push({
      field: 'carrier_code',
      code: 'INVALID_VALUE',
      message: 'Kiểm tra trường này',
    });
  }
  const { period, fields: periodFields } = parsePeriod(query, now);
  fields.push(...periodFields);
  if (fields.length > 0) invalid(fields);
  return {
    ...(period ? { period } : {}),
    ...(carrier ? { carrier_code: carrier } : {}),
  };
}

/**
 * D11: closed key set for `GET /api/v1/audit-dashboard/findings`.
 * Only audit discrepancy types (D1–D7) are accepted; return issues (`R1_RETURN_GOODS`) are refused.
 */
export function dashboardFindingsQuery(
  query: Record<string, unknown>,
  now = new Date()
): AuditDashboardFindingsQuery {
  const fields: Field[] = [];
  if (Object.keys(query).some((k) => !FINDINGS_KEYS.has(k))) {
    fields.push({
      field: 'query',
      code: 'UNKNOWN_FIELD',
      message: 'Kiểm tra trường này',
    });
  }
  const carrier = parseCarrier(query.carrier_code);
  if (query.carrier_code !== undefined && !carrier) {
    fields.push({
      field: 'carrier_code',
      code: 'INVALID_VALUE',
      message: 'Kiểm tra trường này',
    });
  }
  let type: AuditDiscrepancyType | undefined;
  if (query.type !== undefined) {
    if (
      typeof query.type === 'string' &&
      (DISCREPANCY_TYPES as readonly string[]).includes(query.type)
    ) {
      type = query.type as AuditDiscrepancyType;
    } else {
      fields.push({ field: 'type', code: 'INVALID_VALUE', message: 'Kiểm tra trường này' });
    }
  }
  let status: DiscrepancyStatusEnum | undefined;
  if (query.status !== undefined) {
    if (
      typeof query.status === 'string' &&
      (STATUSES as readonly string[]).includes(query.status)
    ) {
      status = query.status as DiscrepancyStatusEnum;
    } else {
      fields.push({ field: 'status', code: 'INVALID_VALUE', message: 'Kiểm tra trường này' });
    }
  }
  const page = parsePositiveInt(query.page, 1, 100000, 'page', fields);
  const page_size = parsePositiveInt(query.page_size, 50, 200, 'page_size', fields);
  const { period, fields: periodFields } = parsePeriod(query, now);
  fields.push(...periodFields);
  if (fields.length > 0) invalid(fields);
  return {
    ...(period ? { period } : {}),
    ...(carrier ? { carrier_code: carrier } : {}),
    ...(type ? { type } : {}),
    ...(status ? { status } : {}),
    page,
    page_size,
  };
}

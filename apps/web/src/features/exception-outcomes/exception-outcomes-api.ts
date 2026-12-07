import type { ExceptionOutcomeCounts, ExceptionOutcomeMetrics } from '@shipde/contracts';
import {
  closed,
  CodLedgerApiError,
  getSessionJson,
  isObject,
  isVnd,
} from '@/features/cod-ledger/cod-ledger-api';

export const EXCEPTION_OUTCOMES_PATH = '/api/v1/reports/exception-outcomes';

export const EXCEPTION_TYPES = [
  'PICKUP_DELAY',
  'STUCK_IN_TRANSIT',
  'DELIVERY_FAIL',
  'STATUS_MISMATCH',
] as const;

export type ExceptionType = (typeof EXCEPTION_TYPES)[number];

export const EXCEPTION_TYPE_LABELS: Record<ExceptionType, string> = {
  PICKUP_DELAY: 'Chậm lấy hàng',
  STUCK_IN_TRANSIT: 'Chậm luân chuyển',
  DELIVERY_FAIL: 'Giao thất bại',
  STATUS_MISMATCH: 'Lệch trạng thái',
};

export type OutcomePeriodPreset = 'default' | '7d' | '30d' | '90d';

export const PERIOD_PRESETS: readonly { value: OutcomePeriodPreset; label: string }[] = [
  { value: 'default', label: 'Mặc định (30 ngày)' },
  { value: '7d', label: '7 ngày gần nhất' },
  { value: '30d', label: '30 ngày gần nhất' },
  { value: '90d', label: '90 ngày gần nhất' },
];

const COUNT_KEYS = [
  'cases',
  'open',
  'rescued',
  'returned',
  'unresolved',
  'resolved',
  'rescue_rate_bps',
  'avg_seconds_to_outcome',
];

const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;

function isTimestamp(v: unknown): v is string {
  const m = typeof v === 'string' ? TIMESTAMP.exec(v) : null;
  if (!m) return false;
  const day = new Date(0);
  day.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}

function isValidCounts(v: Record<string, unknown>): boolean {
  if (
    !isVnd(v.cases, 0) ||
    !isVnd(v.open, 0) ||
    !isVnd(v.rescued, 0) ||
    !isVnd(v.returned, 0) ||
    !isVnd(v.unresolved, 0) ||
    !isVnd(v.resolved, 0)
  ) {
    return false;
  }
  const resolved = v.resolved;
  if (resolved !== v.rescued + v.returned + v.unresolved) return false;
  if (v.cases !== v.open + resolved) return false;
  if (resolved === 0) {
    return v.rescue_rate_bps === null && v.avg_seconds_to_outcome === null;
  }
  return (
    isVnd(v.rescue_rate_bps, 0) && v.rescue_rate_bps <= 10000 && isVnd(v.avg_seconds_to_outcome, 0)
  );
}

export interface DecodedExceptionOutcomes {
  metrics: ExceptionOutcomeMetrics;
  evaluatedAt: string;
  correlationId: string;
}

export function decodeExceptionOutcomes(body: unknown): DecodedExceptionOutcomes | null {
  if (!isObject(body) || !closed(body, ['data', 'meta'])) return null;
  const meta = body.meta;
  if (
    !isObject(meta) ||
    !closed(meta, ['correlation_id', 'evaluated_at']) ||
    typeof meta.correlation_id !== 'string' ||
    meta.correlation_id.trim() === '' ||
    !isTimestamp(meta.evaluated_at)
  ) {
    return null;
  }
  const data = body.data;
  if (!isObject(data) || !closed(data, ['window', 'totals', 'by_type'])) return null;
  const win = data.window;
  if (
    !isObject(win) ||
    !closed(win, ['from', 'to']) ||
    !isTimestamp(win.from) ||
    !isTimestamp(win.to)
  ) {
    return null;
  }
  const totals = data.totals;
  if (
    !isObject(totals) ||
    !closed(totals, [...COUNT_KEYS, 'prevented_returns']) ||
    !isValidCounts(totals) ||
    !isVnd(totals.prevented_returns, 0) ||
    totals.prevented_returns > (totals.rescued as number)
  ) {
    return null;
  }
  if (!Array.isArray(data.by_type) || data.by_type.length !== EXCEPTION_TYPES.length) return null;
  for (let i = 0; i < EXCEPTION_TYPES.length; i++) {
    const row: unknown = data.by_type[i];
    if (
      !isObject(row) ||
      !closed(row, ['exception_type', ...COUNT_KEYS]) ||
      row.exception_type !== EXCEPTION_TYPES[i] ||
      !isValidCounts(row)
    ) {
      return null;
    }
  }
  return {
    metrics: data as unknown as ExceptionOutcomeMetrics,
    evaluatedAt: meta.evaluated_at,
    correlationId: meta.correlation_id,
  };
}

export function buildOutcomesPath(preset: OutcomePeriodPreset, now: Date = new Date()): string {
  if (preset === 'default') return EXCEPTION_OUTCOMES_PATH;
  const days = preset === '7d' ? 7 : preset === '30d' ? 30 : 90;
  const to = now.toISOString();
  const from = new Date(now.getTime() - days * 86_400_000).toISOString();
  const params = new URLSearchParams({ from, to });
  return `${EXCEPTION_OUTCOMES_PATH}?${params.toString()}`;
}

const pctFormatter = new Intl.NumberFormat('vi-VN', {
  minimumFractionDigits: 1,
  maximumFractionDigits: 2,
});

export function formatRescueRate(bps: ExceptionOutcomeCounts['rescue_rate_bps']): string {
  if (bps === null) return 'Chưa có dữ liệu';
  return `${pctFormatter.format(bps / 100)}%`;
}

export function formatDurationSeconds(seconds: number | null): string {
  if (seconds === null) return 'Chưa có dữ liệu';
  if (seconds < 60) return `${seconds} giây`;
  const totalMinutes = Math.floor(seconds / 60);
  if (totalMinutes < 60) return `${totalMinutes} phút`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours < 24) return minutes > 0 ? `${hours} giờ ${minutes} phút` : `${hours} giờ`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days} ngày ${remHours} giờ` : `${days} ngày`;
}

export interface OutcomesQuery {
  preset: OutcomePeriodPreset;
  attempt: number;
}

export async function loadExceptionOutcomes(
  token: string,
  query: OutcomesQuery,
  signal: AbortSignal
): Promise<DecodedExceptionOutcomes> {
  const path = buildOutcomesPath(query.preset);
  const { body, correlationId } = await getSessionJson(token, path, signal);
  const decoded = decodeExceptionOutcomes(body);
  if (!decoded) throw new CodLedgerApiError('unavailable', correlationId);
  return decoded;
}

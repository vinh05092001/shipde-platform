import type { CodDashboard, CodDashboardAmounts, CodLedgerState } from '@shipde/contracts';
import {
  CARRIERS,
  CodLedgerApiError,
  STATES,
  type CarrierFilter,
  carrierFromSearch,
  closed,
  getSessionJson,
  isObject,
  isUuid,
  isVnd,
  oneOf,
} from '@/features/cod-ledger/cod-ledger-api';

/** The applied window and carrier; empty dates let the server pick its default window (D10). */
export interface DashboardQuery {
  from: string;
  to: string;
  carrier: CarrierFilter;
}

/** The query parameters a dashboard URL carries; any other parameter is kept as it is. */
const QUERY_PARAMS = { from: 'from', to: 'to', carrier: 'carrier_code' } as const;

/** The applied query from a dashboard URL: invalid dates and unknown carriers fall back to empty. */
export function queryFromSearch(search: string): DashboardQuery {
  const params = new URLSearchParams(search);
  const day = (key: string) => {
    const value = params.get(key);
    return isDay(value) ? value : '';
  };
  return { from: day('from'), to: day('to'), carrier: carrierFromSearch(search) };
}

/** `search` with the query's filters set (empty ones removed) and unrelated parameters kept. */
export function querySearch(query: DashboardQuery, search = ''): URLSearchParams {
  const params = new URLSearchParams(search);
  for (const key of Object.keys(QUERY_PARAMS) as (keyof DashboardQuery)[]) {
    if (query[key]) params.set(QUERY_PARAMS[key], query[key]);
    else params.delete(QUERY_PARAMS[key]);
  }
  return params;
}

export interface DashboardAnswer {
  dashboard: CodDashboard;
  correlationId: string;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
/** Strict `YYYY-MM-DD` on a real calendar day, years 0000–9999 (A1 D4). */
export function isDay(v: unknown): v is string {
  const m = typeof v === 'string' ? DATE.exec(v) : null;
  if (!m) return false;
  const day = new Date(0);
  day.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}

const AMOUNT_KEYS = [
  'shipment_count',
  'expected_cod_vnd',
  'carrier_reported_cod_vnd',
  'difference_vnd',
  'awaiting_report_count',
] as const;
const DASHBOARD_KEYS = 'from to carrier_code totals bank states carriers batch_count batches'.split(
  ' '
);
const BATCH_KEYS =
  'statement_id carrier_code period_start period_end statement_status shipment_count carrier_reported_cod_vnd bank_status bank_received_count bank_received_vnd'.split(
    ' '
  );

function isAmounts(v: unknown, extra: string[] = []): v is CodDashboardAmounts {
  return (
    isObject(v) &&
    closed(v, [...AMOUNT_KEYS, ...extra]) &&
    isVnd(v.shipment_count, 0) &&
    isVnd(v.expected_cod_vnd, 0) &&
    isVnd(v.carrier_reported_cod_vnd) &&
    isVnd(v.difference_vnd) &&
    isVnd(v.awaiting_report_count, 0) &&
    v.awaiting_report_count <= v.shipment_count
  );
}

const BANK_STATUSES = [
  'NOT_IN_BATCH',
  'MULTIPLE_BATCHES',
  'RESTRICTED',
  'NO_TRANSFER_DUE',
  'AWAITING_BANK',
  'PARTIALLY_RECEIVED',
  'RECEIVED',
] as const;

function validEvidence(status: unknown, amount: unknown, count: unknown, total: number) {
  if (!isVnd(count, 0) || count > total) return false;
  if (count === 0) return status === 'NO_EVIDENCE' && amount === null;
  return status === (count === total ? 'EVIDENCED' : 'PARTLY_EVIDENCED') && isVnd(amount);
}

function validBank(value: unknown, totals: CodDashboardAmounts) {
  if (
    !isObject(value) ||
    !closed(value, ['status', 'received_cod_vnd', 'received_count', 'statuses'])
  )
    return false;
  if (
    !validEvidence(
      value.status,
      value.received_cod_vnd,
      value.received_count,
      totals.shipment_count
    )
  )
    return false;
  const rows: unknown = value.statuses;
  if (!Array.isArray(rows) || rows.length !== BANK_STATUSES.length) return false;
  if (
    !rows.every(
      (row, index): row is CodDashboard['bank']['statuses'][number] =>
        isObject(row) &&
        closed(row, ['bank_status', 'shipment_count', 'expected_cod_vnd']) &&
        row.bank_status === BANK_STATUSES[index] &&
        isVnd(row.shipment_count, 0) &&
        isVnd(row.expected_cod_vnd, 0)
    )
  )
    return false;
  return (
    rows.reduce((sum, row) => sum + row.shipment_count, 0) === totals.shipment_count &&
    rows.reduce((sum, row) => sum + row.expected_cod_vnd, 0) === totals.expected_cod_vnd &&
    rows.find((row) => row.bank_status === 'RECEIVED')?.shipment_count === value.received_count
  );
}

function isBatch(v: unknown) {
  return (
    isObject(v) &&
    closed(v, BATCH_KEYS) &&
    isUuid(v.statement_id) &&
    oneOf(CARRIERS, v.carrier_code) &&
    isDay(v.period_start) &&
    isDay(v.period_end) &&
    typeof v.statement_status === 'string' &&
    isVnd(v.shipment_count, 1) &&
    isVnd(v.carrier_reported_cod_vnd) &&
    validEvidence(v.bank_status, v.bank_received_vnd, v.bank_received_count, v.shipment_count)
  );
}

/**
 * The figures must agree with each other (D13): the states and the carriers each add up to the
 * totals, so a dashboard that loses or invents a shipment or an amount is never shown.
 */
function consistent(d: CodDashboard) {
  const t = d.totals;
  const sum = (list: Array<Record<string, unknown>>, key: string) =>
    list.reduce((acc, item) => acc + (item[key] as number), 0);
  if (d.states.map((s) => s.state).join() !== STATES.join()) return false;
  if (sum(d.states, 'shipment_count') !== t.shipment_count) return false;
  if (sum(d.states, 'expected_cod_vnd') !== t.expected_cod_vnd) return false;
  const awaiting = d.states.find((s) => s.state === 'AWAITING_CARRIER_REPORT');
  if (awaiting?.shipment_count !== t.awaiting_report_count) return false;
  const codes = d.carriers.map((c) => c.carrier_code);
  for (let i = 1; i < codes.length; i++) if (!(codes[i - 1] < codes[i])) return false;
  if (d.carriers.some((c) => c.shipment_count < 1)) return false;
  if (AMOUNT_KEYS.some((key) => sum(d.carriers, key) !== t[key])) return false;
  return d.batches.length <= 100 && d.batch_count >= d.batches.length;
}

/**
 * Strict decode of CodDashboardResponse for `query` (D10, D13): a closed shape, the requested
 * window and the normalized carrier echoed, and figures that agree. Anything else is null.
 */
export function decodeDashboard(body: unknown, query: DashboardQuery): CodDashboard | null {
  if (!isObject(body) || !isObject(body.meta) || !isObject(body.data)) return null;
  if (typeof body.meta.correlation_id !== 'string' || body.meta.correlation_id === '') return null;
  const d = body.data;
  if (!closed(d, DASHBOARD_KEYS) || !isDay(d.from) || !isDay(d.to) || d.from > d.to) return null;
  if ((query.from && d.from !== query.from) || (query.to && d.to !== query.to)) return null;
  if (d.carrier_code !== (query.carrier || null)) return null;
  if (!isAmounts(d.totals) || !validBank(d.bank, d.totals)) return null;
  const stateOk = (s: unknown) =>
    isObject(s) &&
    closed(s, ['state', 'shipment_count', 'expected_cod_vnd']) &&
    oneOf(STATES, s.state as CodLedgerState) &&
    isVnd(s.shipment_count, 0) &&
    isVnd(s.expected_cod_vnd, 0);
  const carrierOk = (c: unknown) =>
    isAmounts(c, ['carrier_code']) && oneOf(CARRIERS, (c as Record<string, unknown>).carrier_code);
  if (!Array.isArray(d.states) || !d.states.every(stateOk)) return null;
  if (!Array.isArray(d.carriers) || !d.carriers.every(carrierOk)) return null;
  if (!isVnd(d.batch_count, 0) || !Array.isArray(d.batches) || !d.batches.every(isBatch))
    return null;
  const dashboard = d as unknown as CodDashboard;
  return consistent(dashboard) ? dashboard : null;
}

/** The session shop's Batch/COD dashboard (statuses and ids as the COD ledger, D13). */
export async function fetchCodDashboard(
  token: string,
  query: DashboardQuery,
  signal: AbortSignal
): Promise<DashboardAnswer> {
  const params = querySearch(query);
  const search = params.size ? `?${params}` : '';
  const { body, correlationId } = await getSessionJson(
    token,
    `/api/v1/cod-ledger/dashboard${search}`,
    signal
  );
  const dashboard = decodeDashboard(body, query);
  if (!dashboard) throw new CodLedgerApiError('unavailable', correlationId);
  return { dashboard, correlationId };
}

/** The ledger filtered to one carrier: the only drill-down `listCodLedger` supports (D12). */
export const ledgerHref = (carrier: CodDashboard['carriers'][number]['carrier_code']) =>
  `/reconciliation/cod-ledger?carrier_code=${carrier}`;

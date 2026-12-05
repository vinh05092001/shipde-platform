import type { AuditDashboard } from '@shipde/contracts';
import { RULE_CODES } from '@/features/audit-findings/findings-api';
import {
  closed,
  CodLedgerApiError,
  type CarrierFilter,
  getSessionJson,
  isObject,
  isVnd,
} from '@/features/cod-ledger/cod-ledger-api';
import { SHIPMENT_STATUS_LABEL } from '@/features/exceptions/labels';

export const MONEY_LABELS = {
  suspected: 'Nghi ngờ',
  verified: 'Đã xác minh',
  carrier_accepted: 'Hãng chấp nhận',
  bank_received: 'Tiền đã về',
} satisfies Record<keyof AuditDashboard['money_levels'], string>;
export const MONEY_LEVELS = Object.keys(MONEY_LABELS) as (keyof typeof MONEY_LABELS)[];
const SHIPMENT_STATUSES = Object.keys(SHIPMENT_STATUS_LABEL);

export type SummaryFilters = { from: string; to: string; carrier: CarrierFilter };

function counts(data: unknown, keys: string[]) {
  return isObject(data) && closed(data, keys) && keys.every((key) => isVnd(data[key], 0));
}

function quality(data: unknown) {
  return (
    data === null ||
    (isObject(data) &&
      closed(data, ['statement_rows', 'import_lines']) &&
      counts(data.statement_rows, ['matched_exact', 'matched_fuzzy', 'unmatched', 'ambiguous']) &&
      counts(data.import_lines, ['valid', 'warning', 'error']))
  );
}

function rows(data: unknown, key: string, expected: readonly string[], fields: string[]) {
  return (
    Array.isArray(data) &&
    data.length === expected.length &&
    data.every(
      (row: unknown, index) =>
        isObject(row) &&
        closed(row, [key, ...fields]) &&
        row[key] === expected[index] &&
        fields.every((field) => isVnd(row[field], 0))
    )
  );
}

function decode(body: unknown): AuditDashboard | null {
  if (
    !isObject(body) ||
    !closed(body, ['data', 'meta']) ||
    !isObject(body.meta) ||
    typeof body.meta.correlation_id !== 'string' ||
    body.meta.correlation_id.trim() === ''
  )
    return null;
  const data = body.data;
  if (
    !isObject(data) ||
    !closed(data, ['data_quality', 'shipment_statuses', 'findings', 'money_levels']) ||
    !quality(data.data_quality) ||
    !rows(data.shipment_statuses, 'status', SHIPMENT_STATUSES, ['count']) ||
    !rows(data.findings, 'type', RULE_CODES, ['open_count', 'closed_count'])
  )
    return null;
  const money = data.money_levels;
  if (
    !isObject(money) ||
    !closed(money, MONEY_LEVELS) ||
    !MONEY_LEVELS.every((level) => counts(money[level], ['count', 'amount_vnd']))
  )
    return null;
  return data as AuditDashboard;
}

export async function loadSummary(token: string, filters: SummaryFilters, signal: AbortSignal) {
  const params = new URLSearchParams();
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  if (filters.carrier) params.set('carrier_code', filters.carrier);
  const search = params.size ? `?${params}` : '';
  const { body, correlationId } = await getSessionJson(
    token,
    `/api/v1/audit-dashboard${search}`,
    signal
  );
  const data = decode(body);
  if (!data) throw new CodLedgerApiError('unavailable', correlationId);
  return data;
}

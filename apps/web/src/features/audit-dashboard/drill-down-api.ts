import type {
  AuditDashboardFindingDetail,
  AuditDashboardFindingItem,
  AuditDashboardFindingsList,
} from '@shipde/contracts';
import { isFinding } from '@/features/audit-findings/findings-api';
import { STATUS_LABEL as CLAIM_STATUS } from '@/features/claim-tracking/tracking-view';
import {
  CARRIERS,
  CodLedgerApiError,
  getSessionJson,
  isObject,
  isUuid,
  isVnd,
  oneOf,
} from '@/features/cod-ledger/cod-ledger-api';
import { SHIPMENT_STATUS_LABEL } from '@/features/exceptions/labels';
import { CASE_STATE_LABEL } from '@/features/finding-cases/case-labels';
import { isTimestamp } from '@/features/tracking/timestamp';
import type { SummaryFilters } from './summary-api';

const URL = '/api/v1/audit-dashboard/findings';
const PAGE_SIZE = 50;

export type DrillDownQuery = SummaryFilters & {
  type: '' | AuditDashboardFindingItem['finding']['rule']['code'];
  status: '' | AuditDashboardFindingItem['finding']['status'];
  page: number;
};

export const MATCH_LABEL = {
  MATCHED_EXACT: 'Khớp chính xác',
  MATCHED_FUZZY: 'Khớp gần đúng',
  UNMATCHED: 'Chưa khớp',
  AMBIGUOUS: 'Có nhiều kết quả khớp',
} satisfies Record<
  NonNullable<AuditDashboardFindingItem['lineage']['statement_row']>['match_status'],
  string
>;

function isShipment(v: unknown) {
  return (
    isObject(v) &&
    isUuid(v.shipment_id) &&
    typeof v.tracking_code === 'string' &&
    typeof v.order_code === 'string' &&
    oneOf(CARRIERS, v.carrier_code) &&
    oneOf(Object.keys(SHIPMENT_STATUS_LABEL), v.current_status)
  );
}

function isCase(v: unknown) {
  if (v === null) return true;
  if (
    !isObject(v) ||
    !isUuid(v.case_id) ||
    !isUuid(v.opened_by) ||
    !isTimestamp(v.opened_at) ||
    !oneOf(Object.keys(CASE_STATE_LABEL), v.status) ||
    !isObject(v.money_levels)
  )
    return false;
  const money = v.money_levels;
  return (
    isVnd(money.suspected_vnd, 0) &&
    [money.verified_vnd, money.accepted_vnd, money.received_vnd].every(
      (amount) => amount === null || isVnd(amount, 0)
    )
  );
}

function isStatementRow(row: unknown) {
  return (
    row === null ||
    (isObject(row) &&
      isUuid(row.statement_id) &&
      isUuid(row.statement_row_id) &&
      isVnd(row.line_number, 1) &&
      typeof row.fee_type === 'string' &&
      typeof row.statement_checksum === 'string' &&
      typeof row.statement_status === 'string' &&
      typeof row.statement_period_start === 'string' &&
      typeof row.statement_period_end === 'string' &&
      isTimestamp(row.statement_created_at) &&
      oneOf(Object.keys(MATCH_LABEL), row.match_status))
  );
}

function isClaim(v: unknown) {
  return (
    isObject(v) &&
    isUuid(v.claim_id) &&
    oneOf(Object.keys(CLAIM_STATUS), v.status) &&
    typeof v.claim_type === 'string' &&
    isTimestamp(v.created_at) &&
    [v.requested_amount_vnd, v.accepted_amount_vnd, v.recovered_amount_vnd].every((amount) =>
      isVnd(amount, 0)
    )
  );
}

function isItem(v: unknown): v is Record<string, unknown> & AuditDashboardFindingItem {
  return (
    isObject(v) &&
    isFinding(v.finding) &&
    isShipment(v.shipment) &&
    isObject(v.lineage) &&
    isStatementRow(v.lineage.statement_row) &&
    isCase(v.case) &&
    Array.isArray(v.claims) &&
    v.claims.every(isClaim)
  );
}

function dataOf(body: unknown) {
  if (
    !isObject(body) ||
    !isObject(body.meta) ||
    typeof body.meta.correlation_id !== 'string' ||
    !body.meta.correlation_id.trim()
  )
    return null;
  return isObject(body.data) ? body.data : null;
}

export async function loadDrillDown(token: string, query: DrillDownQuery, signal: AbortSignal) {
  const params = new URLSearchParams({ page: String(query.page), page_size: String(PAGE_SIZE) });
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  if (query.carrier) params.set('carrier_code', query.carrier);
  if (query.type) params.set('type', query.type);
  if (query.status) params.set('status', query.status);
  const { body, correlationId } = await getSessionJson(token, `${URL}?${params}`, signal);
  const data = dataOf(body);
  const offset = (query.page - 1) * PAGE_SIZE;
  if (
    !data ||
    data.page !== query.page ||
    data.page_size !== PAGE_SIZE ||
    !isVnd(data.total, 0) ||
    !Array.isArray(data.items) ||
    data.items.length !== Math.max(0, Math.min(PAGE_SIZE, data.total - offset)) ||
    data.has_more !== data.total > offset + data.items.length ||
    !data.items.every(isItem) ||
    new Set(data.items.map((item) => item.finding.finding_id.toLowerCase())).size !==
      data.items.length
  ) {
    throw new CodLedgerApiError('unavailable', correlationId);
  }
  return data as unknown as AuditDashboardFindingsList;
}

export async function loadFindingDetail(token: string, query: { id: string }, signal: AbortSignal) {
  const { body, correlationId } = await getSessionJson(
    token,
    `${URL}/${encodeURIComponent(query.id)}`,
    signal
  );
  const data = dataOf(body);
  if (
    !isItem(data) ||
    data.finding.finding_id.toLowerCase() !== query.id.toLowerCase() ||
    !Array.isArray(data.sibling_findings) ||
    !isVnd(data.sibling_finding_count, data.sibling_findings.length) ||
    data.sibling_findings_truncated !== data.sibling_finding_count > data.sibling_findings.length ||
    !data.sibling_findings.every(isFinding) ||
    data.sibling_findings.some((finding) => finding.finding_id === query.id)
  ) {
    throw new CodLedgerApiError('unavailable', correlationId);
  }
  return data as unknown as AuditDashboardFindingDetail;
}

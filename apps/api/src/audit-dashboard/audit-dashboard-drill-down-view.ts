import type {
  ClaimStatusEnum,
  DiscrepancyStatusEnum,
  DiscrepancyTypeEnum,
  MatchingStatusEnum,
  ShipmentStatusEnum,
} from '@prisma/client';
import type {
  AuditDashboardFindingCase,
  AuditDashboardFindingClaim,
  AuditDashboardFindingDetail,
  AuditDashboardFindingItem,
  AuditDashboardStatementLineage,
} from '@shipde/contracts';
import {
  findingView,
  MAX_FINDINGS,
  type FindingRecord,
  type FindingRow,
  type FindingShipment,
} from '../audit-findings/findings-view';
import { CanonicalApiException } from '../auth/auth.service';
import { isoDay } from '../cod-dashboard/cod-dashboard-input';
import { vnd } from '../cod-ledger/cod-ledger-view';

/** Cited statement row plus its statement header metadata (raw_data and storage key excluded). */
export type DrillDownRow = FindingRow & {
  id: string;
  match_status: MatchingStatusEnum;
  statement: {
    merchant_id: string;
    period_start: Date;
    period_end: Date;
    checksum: string;
    status: string;
    created_at: Date;
  };
};

export type DrillDownShipment = FindingShipment & {
  current_status: ShipmentStatusEnum;
  branch_id: string | null;
  warehouse_id: string | null;
  delivered_at: Date | null;
  created_at: Date;
};

export type DrillDownCase = {
  id: string;
  merchant_id: string;
  discrepancy_id: string;
  status: string;
  suspected_vnd: bigint;
  verified_vnd: bigint | null;
  accepted_vnd: bigint | null;
  received_vnd: bigint | null;
  opened_by: string;
  opened_at: Date;
};

export type DrillDownClaim = {
  id: string;
  merchant_id: string;
  shipment_id: string;
  discrepancy_id: string | null;
  status: ClaimStatusEnum;
  claim_type: string;
  requested_amount: bigint;
  accepted_amount: bigint;
  recovered_amount: bigint;
  created_at: Date;
};

export type DetailFindingInput = {
  id: string;
  type: DiscrepancyTypeEnum;
  status: DiscrepancyStatusEnum;
  amount: bigint;
  created_at: Date;
  resolved_at: Date | null;
  shipment: DrillDownShipment;
  statement_row: DrillDownRow | null;
  finding_case: DrillDownCase | null;
  claims: DrillDownClaim[];
};

/**
 * D7/D13: non-negative integer VND. Throws `RangeError` so AuditDashboardFilter answers
 * non-retryable 500 INTERNAL_ERROR instead of rounding or remapping to retryable 503.
 */
function nonNegativeVnd(value: bigint): number {
  const n = vnd(value);
  if (n < 0) throw new RangeError('Negative audit money figure');
  return n;
}

/**
 * Wraps FEAT-AUD-07 `findingView`: its safe-integer failure throws CanonicalApiException(500),
 * which AuditDashboardFilter would remap to retryable 503; convert to RangeError so D7 holds.
 */
function safeFindingView(merchant_id: string, shipment: FindingShipment, record: FindingRecord) {
  try {
    return findingView(merchant_id, shipment, record);
  } catch (err) {
    if (err instanceof CanonicalApiException && err.getStatus() === 500) {
      throw new RangeError('Audit finding figure outside the safe integer range');
    }
    throw err;
  }
}

/**
 * D12: a cited row is lineage only when its statement belongs to the session shop AND the row is
 * matched to (or carries the tracking code of) this waybill — exact FEAT-AUD-07 rule.
 */
function statementLineage(
  merchant_id: string,
  shipment: FindingShipment,
  row: DrillDownRow | null
): AuditDashboardStatementLineage | null {
  if (!row || row.statement.merchant_id !== merchant_id) return null;
  if (row.matched_shipment_id !== shipment.id && row.tracking_code !== shipment.tracking_code) {
    return null;
  }
  return {
    statement_row_id: row.id,
    statement_id: row.statement_id,
    line_number: row.line_number,
    fee_type: row.fee_type,
    match_status: row.match_status,
    statement_period_start: isoDay(row.statement.period_start.getTime()),
    statement_period_end: isoDay(row.statement.period_end.getTime()),
    statement_checksum: row.statement.checksum,
    statement_status: row.statement.status,
    statement_created_at: row.statement.created_at.toISOString(),
  };
}

function caseSummary(
  merchant_id: string,
  findingId: string,
  row: DrillDownCase | null
): AuditDashboardFindingCase | null {
  if (!row || row.merchant_id !== merchant_id || row.discrepancy_id !== findingId) return null;
  return {
    case_id: row.id,
    status: row.status as AuditDashboardFindingCase['status'],
    opened_by: row.opened_by,
    opened_at: row.opened_at.toISOString(),
    money_levels: {
      suspected_vnd: nonNegativeVnd(row.suspected_vnd),
      verified_vnd: row.verified_vnd === null ? null : nonNegativeVnd(row.verified_vnd),
      accepted_vnd: row.accepted_vnd === null ? null : nonNegativeVnd(row.accepted_vnd),
      received_vnd: row.received_vnd === null ? null : nonNegativeVnd(row.received_vnd),
    },
  };
}

function claimSummary(
  merchant_id: string,
  shipmentId: string,
  findingId: string,
  rows: DrillDownClaim[]
): AuditDashboardFindingClaim[] {
  return rows
    .filter(
      (c) =>
        c.merchant_id === merchant_id &&
        c.shipment_id === shipmentId &&
        c.discrepancy_id === findingId
    )
    .map((c) => ({
      claim_id: c.id,
      status: c.status,
      claim_type: c.claim_type,
      requested_amount_vnd: nonNegativeVnd(c.requested_amount),
      accepted_amount_vnd: nonNegativeVnd(c.accepted_amount),
      recovered_amount_vnd: nonNegativeVnd(c.recovered_amount),
      created_at: c.created_at.toISOString(),
    }));
}

/** Pure assembly of one finding drill-down row (D12–D13). */
export function auditDashboardFindingItem(
  merchant_id: string,
  input: DetailFindingInput
): AuditDashboardFindingItem {
  const { shipment } = input;
  const finding = safeFindingView(merchant_id, shipment, {
    id: input.id,
    type: input.type,
    amount: input.amount,
    status: input.status,
    created_at: input.created_at,
    resolved_at: input.resolved_at,
    statement_row: input.statement_row,
  });
  return {
    finding,
    shipment: {
      shipment_id: shipment.id,
      tracking_code: shipment.tracking_code,
      order_code: shipment.order_code,
      carrier_code: shipment.carrier_code as AuditDashboardFindingItem['shipment']['carrier_code'],
      current_status: shipment.current_status,
      branch_id: shipment.branch_id,
      warehouse_id: shipment.warehouse_id,
      delivered_at: shipment.delivered_at ? shipment.delivered_at.toISOString() : null,
      created_at: shipment.created_at.toISOString(),
    },
    lineage: {
      statement_row: statementLineage(merchant_id, shipment, input.statement_row),
    },
    case: caseSummary(merchant_id, input.id, input.finding_case),
    claims: claimSummary(merchant_id, shipment.id, input.id, input.claims),
  };
}

/** Pure assembly of single-finding drill-down detail with sibling findings on the same waybill. */
export function auditDashboardFindingDetailItem(
  merchant_id: string,
  input: DetailFindingInput,
  siblings: FindingRecord[],
  siblingCount: number
): AuditDashboardFindingDetail {
  const base = auditDashboardFindingItem(merchant_id, input);
  const shown = siblings.slice(0, MAX_FINDINGS);
  return {
    ...base,
    sibling_finding_count: siblingCount,
    sibling_findings_truncated: siblingCount > shown.length,
    sibling_findings: shown.map((s) => safeFindingView(merchant_id, input.shipment, s)),
  };
}

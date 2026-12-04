import type { DiscrepancyStatusEnum, DiscrepancyTypeEnum } from '@prisma/client';
import { formatStructuredLog } from '@shipde/config';
import type { FindingCase } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';

/** The finding columns a case decision and view need; the branch and warehouse decide scope. */
export const FINDING_SELECT = {
  id: true,
  type: true,
  status: true,
  tracking_code: true,
  shipment_id: true,
  amount: true,
  branch_id: true,
  warehouse_id: true,
} as const;

export const CASE_SELECT = {
  id: true,
  discrepancy_id: true,
  status: true,
  suspected_vnd: true,
  verified_vnd: true,
  accepted_vnd: true,
  received_vnd: true,
  opened_by: true,
  opened_at: true,
} as const;

export type FindingRow = {
  id: string;
  type: DiscrepancyTypeEnum;
  status: DiscrepancyStatusEnum;
  tracking_code: string;
  shipment_id: string;
  amount: bigint;
  branch_id: string | null;
  warehouse_id: string | null;
};

export type CaseRow = {
  id: string;
  discrepancy_id: string;
  status: string;
  suspected_vnd: bigint;
  verified_vnd: bigint | null;
  accepted_vnd: bigint | null;
  received_vnd: bigint | null;
  opened_by: string;
  opened_at: Date;
};

const MAX_VND = BigInt(Number.MAX_SAFE_INTEGER);

/**
 * D5: money is integer VND. A stored amount outside 0..MAX_SAFE_INTEGER cannot be represented
 * exactly in JSON, so the request fails closed (non-retryable 500) instead of rounding.
 */
export function vnd(value: bigint): number {
  // A missing column (undefined) would otherwise become NaN in the JSON; fail closed instead.
  if (typeof value !== 'bigint' || value < 0n || value > MAX_VND) {
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Finding case amount outside the safe integer range',
        metadata: { error: 'AmountOutOfRange' },
      })
    );
    throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Số tiền vượt giới hạn xử lý', false);
  }
  return Number(value);
}

/** The case with the finding it was opened for. Only ids, codes and amounts leave the API. */
export function caseView(row: CaseRow, finding: FindingRow): FindingCase {
  return {
    id: row.id,
    finding_id: row.discrepancy_id,
    status: row.status as FindingCase['status'],
    suspected_vnd: vnd(row.suspected_vnd),
    // FEAT-CAS-02: each level as stored, never derived from another; null = not established.
    verified_vnd: row.verified_vnd === null ? null : vnd(row.verified_vnd),
    accepted_vnd: row.accepted_vnd === null ? null : vnd(row.accepted_vnd),
    received_vnd: row.received_vnd === null ? null : vnd(row.received_vnd),
    opened_by: row.opened_by,
    opened_at: row.opened_at.toISOString(),
    finding: {
      type: finding.type,
      status: finding.status,
      tracking_code: finding.tracking_code,
      shipment_id: finding.shipment_id,
    },
  };
}

// FEAT-MIS-01 A2: classify one page of delivered waybills without a statement line against the
// approved settlement policy version in force on each delivery day (D12, D13). Pure computation.
import type { MissingStatementItem } from '@shipde/contracts';
import {
  type ApprovedPolicyRow,
  resolveEffectiveSettlementPolicy,
} from '../settlement-policies/effective-settlement-policy';
import { classifyMissingStatement } from './missing-statement-classifier';
import type { MissingShipmentRow } from './missing-statement-list.repository';
import type { FrozenRemittance } from './missing-statement-remittance';

/**
 * One item per row, in the row order. Two versions in force fail closed to DATA_INCOMPLETE
 * INVALID_SETTLEMENT_POLICY without a version id. A frozen member retains its original milestones.
 */
export function classifyMissingPage(
  rows: readonly MissingShipmentRow[],
  policies: readonly ApprovedPolicyRow[],
  now: Date,
  remittances?: ReadonlyMap<string, FrozenRemittance>
): MissingStatementItem[] {
  return rows.map((row) => {
    const resolved = resolveEffectiveSettlementPolicy(
      policies,
      row.carrier_account_id,
      row.delivered_at
    );
    const base = {
      shipment_id: row.id,
      tracking_code: row.tracking_code,
      carrier_account_id: row.carrier_account_id,
      delivered_at:
        row.delivered_at instanceof Date && Number.isFinite(row.delivered_at.getTime())
          ? row.delivered_at.toISOString()
          : null,
    };
    const remittance = remittances && (remittances.get(row.id) ?? null);
    if (!remittance && !resolved.ok && resolved.reason_code === 'AMBIGUOUS_SETTLEMENT_POLICY')
      return {
        ...base,
        state: 'DATA_INCOMPLETE',
        reason_code: 'INVALID_SETTLEMENT_POLICY',
        policy_version_id: null,
        milestones: null,
      };
    const result = classifyMissingStatement({
      now,
      delivered_at: row.delivered_at,
      terms: resolved.ok ? resolved.terms : null,
      has_statement_line: false,
      valid_exclusion: false,
      remittance,
    });
    // has_statement_line is false, so the classifier always returns a result.
    if (result === null) throw new TypeError('a missing waybill must classify');
    return {
      ...base,
      state: result.state,
      reason_code: result.reason_code,
      policy_version_id: result.policy_version_id,
      milestones: result.milestones ? { ...result.milestones } : null,
    };
  });
}

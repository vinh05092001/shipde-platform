import type { MatchStatus } from './waybill-match';

export type ProcessingStatus =
  | 'MATCHED'
  | 'SOURCE_ONLY'
  | 'CARRIER_ONLY'
  | 'AMBIGUOUS'
  | 'DATA_INCOMPLETE';

/** Lines of the carrier account's statement imports that carry the waybill, by import status. */
export type StatementEvidence = { staged: number; blocked: number };

/**
 * FEAT-MAT-04 D3: exactly one processing status per waybill (BR-AUD-03), first rule that applies:
 * 1. the primary exact rule is AMBIGUOUS → AMBIGUOUS (no shipment is ever picked);
 * 2. a STAGED statement line carries it → MATCHED with one shipment, else CARRIER_ONLY;
 * 3. only lines of BLOCKED statements carry it → DATA_INCOMPLETE (the carrier evidence is unusable
 *    until a corrected statement is staged);
 * 4. one shipment and no statement line → SOURCE_ONLY;
 * 5. neither side knows the waybill → null (the caller answers 404).
 */
export function decideProcessingStatus(
  match: MatchStatus,
  evidence: StatementEvidence
): ProcessingStatus | null {
  if (match === 'AMBIGUOUS') return 'AMBIGUOUS';
  if (evidence.staged > 0) return match === 'MATCHED' ? 'MATCHED' : 'CARRIER_ONLY';
  if (evidence.blocked > 0) return 'DATA_INCOMPLETE';
  return match === 'MATCHED' ? 'SOURCE_ONLY' : null;
}

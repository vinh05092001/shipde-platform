import type { ExceptionCaseStatusEnum } from '@prisma/client';
import { REFERENCE_STEP, STEP_CODES, type StepCode, type StepInput } from './checklist-input';
import { CLOSED } from './redelivery-rules';

/** What a checklist decision reads of the stored request. */
export type ChecklistState = {
  path: string;
  status: string;
  version: number;
  checklist_done: string[];
  carrier_reference: string | null;
};

export type ChecklistRefusal =
  | { code: 'CHECKLIST_NOT_APPLICABLE' }
  | { code: 'STEP_ALREADY_DONE' }
  | { code: 'CHECKLIST_CLOSED' }
  | { code: 'VERSION_CONFLICT'; current_version: number }
  | { code: 'CHECKLIST_INCOMPLETE'; missing_steps: StepCode[] }
  | { code: 'CASE_CLOSED' };

/** The steps not ticked yet, in checklist order. */
export function missingSteps(done: readonly string[]): StepCode[] {
  return STEP_CODES.filter((code) => !done.includes(code));
}

/**
 * D11: a carrier command has no checklist; a step already done is answered from state (REPLAY when
 * the reference is the stored one, else STEP_ALREADY_DONE); a closed checklist takes no new tick;
 * otherwise the version must be the request's. TICK means the step may be recorded.
 */
export function tickDecision(
  row: ChecklistState,
  input: StepInput
): 'REPLAY' | 'TICK' | ChecklistRefusal {
  if (row.path !== 'MANUAL_CHECKLIST') return { code: 'CHECKLIST_NOT_APPLICABLE' };
  if (row.checklist_done.includes(input.step))
    return input.step !== REFERENCE_STEP || input.carrier_reference === row.carrier_reference
      ? 'REPLAY'
      : { code: 'STEP_ALREADY_DONE' };
  if (row.status !== 'CHECKLIST_OPEN') return { code: 'CHECKLIST_CLOSED' };
  if (row.version !== input.version)
    return { code: 'VERSION_CONFLICT', current_version: row.version };
  return 'TICK';
}

/**
 * D12, in order: a closed checklist replays; a carrier command has none to close; the version must be
 * the request's; every step must be done; a finished or returning case takes no reattempt.
 */
export function closeDecision(
  row: ChecklistState,
  version: number,
  caseStatus: ExceptionCaseStatusEnum
): 'REPLAY' | 'CLOSE' | ChecklistRefusal {
  if (row.path === 'MANUAL_CHECKLIST' && row.status === 'CHECKLIST_DONE') return 'REPLAY';
  if (row.path !== 'MANUAL_CHECKLIST') return { code: 'CHECKLIST_NOT_APPLICABLE' };
  if (row.version !== version) return { code: 'VERSION_CONFLICT', current_version: row.version };
  const missing = missingSteps(row.checklist_done);
  if (missing.length) return { code: 'CHECKLIST_INCOMPLETE', missing_steps: missing };
  if (CLOSED.has(caseStatus)) return { code: 'CASE_CLOSED' };
  return 'CLOSE';
}

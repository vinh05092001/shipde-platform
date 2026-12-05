import type { FindingCaseTransitionRequest } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';

/** RBAC matrix "Verify/submit claim": a case decision moves the claim. Held with the audit grant. */
export const TRANSITION_PERMISSION = 'claim:verify_submit';

export type CaseState = FindingCaseTransitionRequest['to'];

/** The closed value set of the discrepancy-case machine (STATE-MACHINES.md), as the DB CHECK. */
export const CASE_STATES: readonly CaseState[] = [
  'SUSPECTED',
  'NEEDS_DATA',
  'INTERNALLY_VERIFIED',
  'DISMISSED',
  'READY_TO_SUBMIT',
  'SUBMITTED',
  'CARRIER_ACCEPTED_FULL',
  'CARRIER_ACCEPTED_PARTIAL',
  'CARRIER_REJECTED',
  'SUPPLEMENTING',
  'ACCEPTED_UNPAID',
  'PARTIALLY_RECOVERED',
  'RECOVERED_FULL',
  'CLOSED_RECOVERED',
  'CLOSED_UNRECOVERED',
];

/**
 * FEAT-CAS-03 D2: the edges of the discrepancy-case machine a person decides. The recovery edges
 * (ACCEPTED_UNPAID or PARTIALLY_RECOVERED to PARTIALLY_RECOVERED/RECOVERED_FULL, and RECOVERED_FULL
 * to CLOSED_RECOVERED) follow recorded recovery installments (A2) and are not accepted here.
 */
export const MANUAL_EDGES: ReadonlyMap<CaseState, ReadonlySet<CaseState>> = new Map<
  CaseState,
  ReadonlySet<CaseState>
>([
  ['SUSPECTED', new Set<CaseState>(['NEEDS_DATA', 'INTERNALLY_VERIFIED', 'DISMISSED'])],
  ['NEEDS_DATA', new Set<CaseState>(['SUSPECTED'])],
  ['INTERNALLY_VERIFIED', new Set<CaseState>(['READY_TO_SUBMIT'])],
  ['READY_TO_SUBMIT', new Set<CaseState>(['SUBMITTED'])],
  [
    'SUBMITTED',
    new Set<CaseState>(['CARRIER_ACCEPTED_FULL', 'CARRIER_ACCEPTED_PARTIAL', 'CARRIER_REJECTED']),
  ],
  ['CARRIER_ACCEPTED_FULL', new Set<CaseState>(['ACCEPTED_UNPAID'])],
  ['CARRIER_ACCEPTED_PARTIAL', new Set<CaseState>(['SUPPLEMENTING', 'ACCEPTED_UNPAID'])],
  ['CARRIER_REJECTED', new Set<CaseState>(['SUPPLEMENTING', 'CLOSED_UNRECOVERED'])],
  ['SUPPLEMENTING', new Set<CaseState>(['SUBMITTED'])],
]);

export function isManualEdge(from: CaseState, to: CaseState): boolean {
  return MANUAL_EDGES.get(from)?.has(to) ?? false;
}

/**
 * FEAT-CAS-03 D17: closing a fully recovered case. Not a bare decision: the service accepts it only
 * while the recorded installments total exactly the accepted amount.
 */
export function isRecoveredClose(from: CaseState, to: CaseState): boolean {
  return from === 'RECOVERED_FULL' && to === 'CLOSED_RECOVERED';
}

type Field = { field: string; code: string; message: string };

function invalid(fields: Field[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Yêu cầu chuyển trạng thái hồ sơ không hợp lệ',
    false,
    undefined,
    fields
  );
}

const STATE_SET = new Set<string>(CASE_STATES);

/**
 * D3: the body is exactly `{ from, to }`, both closed state names. `from` is the state the caller
 * saw, so a decision taken on a stale view is refused instead of applied. Submitted values are
 * never echoed in a field error.
 */
export function transitionInput(body: unknown): { from: CaseState; to: CaseState } {
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    return invalid([
      { field: 'body', code: 'REQUIRED', message: 'Cần nội dung JSON dạng đối tượng' },
    ]);
  const fields: Field[] = [];
  for (const key of Object.keys(body))
    if (key !== 'from' && key !== 'to')
      fields.push({ field: 'body', code: 'UNKNOWN_FIELD', message: 'Có trường không được hỗ trợ' });
  const record = body as Record<string, unknown>;
  for (const key of ['from', 'to'] as const) {
    const value = Object.hasOwn(record, key) ? record[key] : undefined;
    if (value === undefined)
      fields.push({ field: key, code: 'REQUIRED', message: 'Thiếu trạng thái' });
    else if (typeof value !== 'string' || !STATE_SET.has(value))
      fields.push({ field: key, code: 'INVALID_STATE', message: 'Trạng thái không hợp lệ' });
  }
  if (fields.length) return invalid(fields);
  return { from: record.from as CaseState, to: record.to as CaseState };
}

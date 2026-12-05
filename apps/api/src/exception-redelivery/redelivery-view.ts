import type { ExceptionRedelivery } from '@shipde/contracts';
import { MANUAL_CHECKLIST } from './redelivery-rules';

export type RequestRow = {
  id: string;
  case_id: string;
  path: string;
  status: string;
  capability_outcome: string | null;
  version: number;
  checklist_done: string[];
  carrier_reference: string | null;
  closed_at: Date | null;
  created_at: Date;
};
export type CaseNow = { status: ExceptionRedelivery['case_status']; version: number };

export const REQUEST_FIELDS = {
  id: true,
  case_id: true,
  path: true,
  status: true,
  capability_outcome: true,
  version: true,
  checklist_done: true,
  carrier_reference: true,
  closed_at: true,
  created_at: true,
} as const;

/**
 * The response shape of every redelivery answer (A1 and A2, D15). Stored values are bounded by the
 * migration's CHECK lists, which equal the contract enums; the checklist is derived from the path.
 */
export function view(row: RequestRow, kase: CaseNow, replayed: boolean): ExceptionRedelivery {
  const done = new Set(row.checklist_done);
  return {
    id: row.id,
    case_id: row.case_id,
    path: row.path as ExceptionRedelivery['path'],
    status: row.status as ExceptionRedelivery['status'],
    capability_outcome: row.capability_outcome as ExceptionRedelivery['capability_outcome'],
    version: row.version,
    checklist:
      row.path === 'MANUAL_CHECKLIST'
        ? MANUAL_CHECKLIST.map((item) => ({ ...item, done: done.has(item.code) }))
        : [],
    carrier_reference: row.carrier_reference,
    closed_at: row.closed_at ? row.closed_at.toISOString() : null,
    case_status: kase.status,
    case_version: kase.version,
    created_at: row.created_at.toISOString(),
    replayed,
  };
}

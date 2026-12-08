import { ACCOUNT, command } from './shipment-create-fixtures';
import { ID } from './shipment-draft-fixtures';
import type { Stub } from './shipment-draft-fixtures';

// FEAT-SHP-03 Slice B: stubbed answers of startShipmentBulkCreateJob and getShipmentBulkCreateJob
// over three frozen rows. The browser spec checks every answer it serves against the OpenAPI
// response schema, and shipment-bulk-create-api.test.ts checks the builders and the decoder.
export const JOB = '55555555-6666-4777-8888-999999999999';
export const DRAFT_B = '66666666-7777-4888-8999-aaaaaaaaaaaa';
export const DRAFT_C = '77777777-8888-4999-8aaa-bbbbbbbbbbbb';
export const SHIPMENT_A = '44444444-5555-4666-8777-888888888888';
export const SHIPMENT_C = '88888888-9999-4aaa-8bbb-cccccccccccc';
export const ROWS = [
  { draft_id: ID, version: 3, carrier_account_id: ACCOUNT },
  { draft_id: DRAFT_B, version: 2, carrier_account_id: ACCOUNT },
  { draft_id: DRAFT_C, version: 1, carrier_account_id: ACCOUNT },
];
const at = '2026-12-04T05:00:00.000Z';

const rowError = (status: number, code: string, extra: object = {}) => ({
  status,
  code,
  message: 'backend diagnostic secret',
  retryable: status >= 500,
  next_action: status >= 500 ? 'REPEAT_BATCH' : null,
  fields: [],
  current_version: null,
  ...extra,
});

/** Row 0 created, row 1 refused with VERSION_CONFLICT, row 2 not confirmed. */
export const ANSWERS = [
  {
    index: 0,
    draft_id: ID,
    outcome: 'COMMAND',
    command: (command('CREATED', 3).json as { data: unknown }).data,
    error: null,
  },
  {
    index: 1,
    draft_id: DRAFT_B,
    outcome: 'REJECTED',
    command: null,
    error: rowError(409, 'VERSION_CONFLICT', { current_version: 4 }),
  },
  {
    index: 2,
    draft_id: DRAFT_C,
    outcome: 'NOT_CONFIRMED',
    command: null,
    error: rowError(503, 'ROW_NOT_CONFIRMED'),
  },
];

const SUMS = ['created', 'create_failed', 'outcome_unknown', 'creating', 'rejected'] as const;
const summaryOf = (rows: (typeof ANSWERS)[number][]) => {
  if (!rows.length) return null;
  const sum: Record<string, number> = { total: rows.length, not_confirmed: 0 };
  for (const k of SUMS) sum[k] = 0;
  for (const r of rows)
    if (r.outcome === 'REJECTED') sum.rejected++;
    else if (r.outcome === 'NOT_CONFIRMED') sum.not_confirmed++;
    else sum.created++;
  return sum;
};

/** The job after `answered` rows, in the state the A2 job view gives it. */
export const job = (
  answered: number,
  status: 'RUNNING' | 'STALLED' | 'COMPLETED',
  httpStatus = 200,
  extra: Record<string, unknown> = {}
): Stub => {
  const rows = ANSWERS.slice(0, answered);
  const unconfirmed = rows.some((r) => r.outcome === 'NOT_CONFIRMED');
  const next = {
    RUNNING: 'POLL',
    STALLED: 'REPEAT_BATCH',
    COMPLETED: unconfirmed ? 'REPEAT_BATCH' : null,
  };
  return {
    status: httpStatus,
    json: {
      data: {
        job_id: JOB,
        status,
        next_action: next[status],
        progress: { processed: rows.length, total: ROWS.length },
        summary: summaryOf(rows),
        rows,
        created_at: at,
        completed_at: status === 'COMPLETED' ? at : null,
        ...extra,
      },
      meta: { correlation_id: `corr-job-${status.toLowerCase()}-${answered}` },
    },
  };
};

/** A row 2 answered on the resend: its command, created. */
export const resolved = (): Stub => {
  const done = job(3, 'COMPLETED');
  const data = (done.json as { data: { rows: unknown[]; summary: Record<string, number> } }).data;
  const created = (command('CREATED', 1).json as { data: Record<string, unknown> }).data;
  data.rows[2] = {
    index: 2,
    draft_id: DRAFT_C,
    outcome: 'COMMAND',
    command: { ...created, draft_id: DRAFT_C, shipment_id: SHIPMENT_C },
    error: null,
  };
  Object.assign(data, { next_action: null });
  Object.assign(data.summary, { created: 2, not_confirmed: 0 });
  return done;
};

import type { Prisma } from '@prisma/client';
import type { ShipmentBulkCreateJob, ShipmentBulkCreateRow } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { summarize } from './shipment-bulk-create-policy';

/** A running job whose heartbeat is older than this is STALLED and may be resumed (A2 D11, D12). */
export const JOB_STALE_MS = 120_000;

type JobRecord = {
  id: string;
  status: string;
  row_count: number;
  heartbeat_at: Date;
  created_at: Date;
  completed_at: Date | null;
};
type StoredRow = { row_index: number; result: Prisma.JsonValue };

export function jobNotFound(): never {
  throw new CanonicalApiException(
    404,
    'RESOURCE_NOT_FOUND',
    'Không tìm thấy tác vụ tạo vận đơn hàng loạt'
  );
}

/** Running, but no row has been answered for JOB_STALE_MS: its runner stopped. */
export function stalled(job: Pick<JobRecord, 'status' | 'heartbeat_at'>, now: number): boolean {
  return job.status === 'RUNNING' && now - job.heartbeat_at.getTime() >= JOB_STALE_MS;
}

/**
 * A repeated start request takes the run over only when the job stalled, or finished with rows
 * whose outcome was not confirmed (D12). A job that is still moving is left to its runner.
 */
export function resumable(
  job: Pick<JobRecord, 'status' | 'heartbeat_at'>,
  unconfirmed: boolean,
  now: number
): boolean {
  return stalled(job, now) || (job.status === 'COMPLETED' && unconfirmed);
}

/** The job view: status, progress, summary and the stored answers in row order (D11). */
export function jobView(
  job: JobRecord,
  stored: StoredRow[],
  now = Date.now()
): ShipmentBulkCreateJob {
  const rows = [...stored]
    .sort((a, b) => a.row_index - b.row_index)
    .map((r) => r.result as unknown as ShipmentBulkCreateRow);
  const status =
    job.status === 'COMPLETED' ? 'COMPLETED' : stalled(job, now) ? 'STALLED' : 'RUNNING';
  const unconfirmed = rows.some((r) => r.outcome === 'NOT_CONFIRMED');
  return {
    job_id: job.id,
    status,
    next_action:
      status === 'RUNNING' ? 'POLL' : status === 'STALLED' || unconfirmed ? 'REPEAT_BATCH' : null,
    progress: { processed: rows.length, total: job.row_count },
    summary: rows.length ? summarize(rows) : null,
    rows,
    created_at: job.created_at.toISOString(),
    completed_at: job.completed_at?.toISOString() ?? null,
  };
}

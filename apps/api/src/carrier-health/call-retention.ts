import type { PrismaService } from '../prisma/prisma.service';
import { dbNow, lookbackStart } from './call-stats';

/** Rows per DELETE: short statements and locks, well under the bind-parameter limit (D10). */
export const RETENTION_BATCH = 1000;
/** Batches per run; a larger backlog drains over later ticks instead of one long run. */
export const RETENTION_MAX_BATCHES = 20;

/**
 * Deletes call events at or before the lookback start, which no health read includes, so health
 * within the lookback is unchanged (AC-08). Each batch is its own statement over the age index.
 * Retention is a platform policy applied to every tenant alike; no tenant input selects rows.
 */
export async function purgeExpiredCallEvents(
  db: PrismaService,
  batch = RETENTION_BATCH,
  maxBatches = RETENTION_MAX_BATCHES
) {
  const cutoff = lookbackStart(await dbNow(db));
  let deleted = 0;
  for (let i = 0; i < maxBatches; i++) {
    const n = await db.$executeRaw`
      DELETE FROM carrier_call_events WHERE id IN (
        SELECT id FROM carrier_call_events WHERE occurred_at <= ${cutoff}
        ORDER BY occurred_at LIMIT ${batch})`;
    deleted += n;
    if (n < batch) break;
  }
  return deleted;
}

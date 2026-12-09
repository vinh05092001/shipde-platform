import { Prisma } from '@prisma/client';

/**
 * Risk 5 (P1, review-0912-architecture): BullMQ jobs and delivered outbox rows were kept forever.
 * This module owns the bounded retention for both. Values come from the worker's environment and
 * fail closed: a malformed value stops the worker at startup instead of silently keeping everything.
 */

const DAY_SECONDS = 24 * 60 * 60;

export interface KeepJobsPolicy {
  /** Seconds a finished job is kept in Redis. */
  age: number;
  /** Most finished jobs of this kind kept per queue. */
  count: number;
}

export interface RetentionConfig {
  completedJobs: KeepJobsPolicy;
  failedJobs: KeepJobsPolicy;
  /** Delivered (PUBLISHED) outbox rows older than this many days are deleted. */
  outboxRetentionDays: number;
  /** How often the outbox cleanup runs; 0 turns the cleanup off. */
  outboxCleanupIntervalMs: number;
  /** Rows deleted per statement; each statement is its own short transaction. */
  outboxCleanupBatchSize: number;
  /** Most statements per run, so one run never holds the worker for long. */
  outboxCleanupMaxBatches: number;
}

export const RETENTION_DEFAULTS: RetentionConfig = {
  completedJobs: { age: 7 * DAY_SECONDS, count: 10_000 },
  failedJobs: { age: 30 * DAY_SECONDS, count: 50_000 },
  outboxRetentionDays: 30,
  outboxCleanupIntervalMs: 60 * 60 * 1000,
  outboxCleanupBatchSize: 1_000,
  outboxCleanupMaxBatches: 50,
};

export class RetentionConfigError extends Error {
  constructor(public readonly invalidFields: string[]) {
    super(`Retention configuration invalid: ${invalidFields.join(', ')}`);
    this.name = 'RetentionConfigError';
  }
}

function readInt(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  min: number,
  max: number,
  invalid: string[]
): number {
  const raw = env[name];
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) {
    invalid.push(`${name} (must be an integer between ${min} and ${max})`);
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    invalid.push(`${name} (must be an integer between ${min} and ${max})`);
    return fallback;
  }
  return value;
}

/** Parses the retention settings. Every value has a bounded default; none can mean "keep forever". */
export function resolveRetentionConfig(env: NodeJS.ProcessEnv = process.env): RetentionConfig {
  const invalid: string[] = [];
  const d = RETENTION_DEFAULTS;
  const config: RetentionConfig = {
    completedJobs: {
      age: readInt(
        env,
        'BULLMQ_COMPLETED_JOB_MAX_AGE_SECONDS',
        d.completedJobs.age,
        60,
        90 * DAY_SECONDS,
        invalid
      ),
      count: readInt(
        env,
        'BULLMQ_COMPLETED_JOB_MAX_COUNT',
        d.completedJobs.count,
        1,
        1_000_000,
        invalid
      ),
    },
    failedJobs: {
      age: readInt(
        env,
        'BULLMQ_FAILED_JOB_MAX_AGE_SECONDS',
        d.failedJobs.age,
        60,
        365 * DAY_SECONDS,
        invalid
      ),
      count: readInt(env, 'BULLMQ_FAILED_JOB_MAX_COUNT', d.failedJobs.count, 1, 1_000_000, invalid),
    },
    // At least 7 days: outbox idempotency keys dedupe producer retries while the row exists.
    outboxRetentionDays: readInt(
      env,
      'OUTBOX_RETENTION_DAYS',
      d.outboxRetentionDays,
      7,
      3650,
      invalid
    ),
    outboxCleanupIntervalMs: readInt(
      env,
      'OUTBOX_CLEANUP_INTERVAL_MS',
      d.outboxCleanupIntervalMs,
      0,
      7 * DAY_SECONDS * 1000,
      invalid
    ),
    outboxCleanupBatchSize: readInt(
      env,
      'OUTBOX_CLEANUP_BATCH_SIZE',
      d.outboxCleanupBatchSize,
      1,
      10_000,
      invalid
    ),
    outboxCleanupMaxBatches: readInt(
      env,
      'OUTBOX_CLEANUP_MAX_BATCHES',
      d.outboxCleanupMaxBatches,
      1,
      50,
      invalid
    ),
  };
  if (config.outboxCleanupIntervalMs > 0 && config.outboxCleanupIntervalMs < 60_000) {
    invalid.push('OUTBOX_CLEANUP_INTERVAL_MS (0 to turn off, otherwise at least 60000)');
  }
  if (invalid.length) throw new RetentionConfigError(invalid);
  return config;
}

/** BullMQ default job options: every finished job leaves Redis after a bounded age or count. */
export function boundedJobRemoval(config: RetentionConfig): {
  removeOnComplete: KeepJobsPolicy;
  removeOnFail: KeepJobsPolicy;
} {
  return {
    removeOnComplete: { ...config.completedJobs },
    removeOnFail: { ...config.failedJobs },
  };
}

interface RawExecutor {
  $executeRaw(query: Prisma.Sql): Promise<number>;
}

/**
 * Deletes delivered outbox rows older than the retention window, in short batches.
 * Only PUBLISHED rows are touched: PENDING, PROCESSING, FAILED (kept for the /admin/jobs requeue) and
 * DISCARDED rows stay. SKIP LOCKED lets several worker replicas run it at once without waiting on
 * each other or on a dispatcher that holds a row.
 */
export async function purgeDeliveredOutbox(
  db: RawExecutor,
  config: Pick<
    RetentionConfig,
    'outboxRetentionDays' | 'outboxCleanupBatchSize' | 'outboxCleanupMaxBatches'
  >,
  now: Date = new Date()
): Promise<{ deleted: number; batches: number; cutoff: Date }> {
  const cutoff = new Date(now.getTime() - config.outboxRetentionDays * DAY_SECONDS * 1000);
  let deleted = 0;
  let batches = 0;
  while (batches < config.outboxCleanupMaxBatches) {
    const count = await db.$executeRaw(Prisma.sql`
      WITH victims AS MATERIALIZED (
        SELECT id FROM outbox_events
        WHERE status = 'PUBLISHED'
          AND COALESCE(published_at, created_at) < ${cutoff.toISOString()}::timestamptz
        LIMIT ${config.outboxCleanupBatchSize}
        FOR UPDATE SKIP LOCKED
      )
      DELETE FROM outbox_events AS e USING victims
      WHERE e.id = victims.id AND e.status = 'PUBLISHED'`);
    batches++;
    deleted += count;
    if (count < config.outboxCleanupBatchSize) break;
  }
  return { deleted, batches, cutoff };
}

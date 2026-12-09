import { strict as assert } from 'node:assert';
import { afterAll, beforeAll, describe, mock, test } from 'bun:test';
import { createRequire } from 'node:module';
import type { PGlite as PGliteType } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import { NOTIFICATION_QUEUE_NAME, SMOKE_QUEUE_NAME } from '@shipde/contracts';
import {
  RETENTION_DEFAULTS,
  RetentionConfigError,
  boundedJobRemoval,
  purgeDeliveredOutbox,
  resolveRetentionConfig,
} from './outbox-retention';

/** Risk 5 (P1, review-0912-architecture): bounded BullMQ retention and delivered-outbox cleanup. */

const DAY = 24 * 60 * 60 * 1000;

// PGlite is a dependency of @shipde/testkit (the worker's dev dependency), not of the worker itself.
const fromTestkit = createRequire(require.resolve('@shipde/testkit/package.json'));
const { PGlite } = fromTestkit('@electric-sql/pglite') as { PGlite: typeof PGliteType };

describe('retention config', () => {
  test('defaults bound both finished-job kinds by age and count', () => {
    const config = resolveRetentionConfig({});
    assert.deepEqual(config, RETENTION_DEFAULTS);
    assert.deepEqual(boundedJobRemoval(config), {
      removeOnComplete: { age: 7 * 24 * 3600, count: 10_000 },
      removeOnFail: { age: 30 * 24 * 3600, count: 50_000 },
    });
    assert.equal(config.outboxRetentionDays, 30);
    assert.equal(config.outboxCleanupIntervalMs, 3_600_000);
  });

  test('reads explicit values and lets 0 turn the outbox cleanup off', () => {
    const config = resolveRetentionConfig({
      BULLMQ_COMPLETED_JOB_MAX_AGE_SECONDS: '3600',
      BULLMQ_COMPLETED_JOB_MAX_COUNT: '500',
      BULLMQ_FAILED_JOB_MAX_AGE_SECONDS: '86400',
      BULLMQ_FAILED_JOB_MAX_COUNT: '900',
      OUTBOX_RETENTION_DAYS: '14',
      OUTBOX_CLEANUP_INTERVAL_MS: '0',
      OUTBOX_CLEANUP_BATCH_SIZE: '250',
      OUTBOX_CLEANUP_MAX_BATCHES: '2',
    });
    assert.deepEqual(config.completedJobs, { age: 3600, count: 500 });
    assert.deepEqual(config.failedJobs, { age: 86400, count: 900 });
    assert.equal(config.outboxRetentionDays, 14);
    assert.equal(config.outboxCleanupIntervalMs, 0);
    assert.equal(config.outboxCleanupBatchSize, 250);
    assert.equal(config.outboxCleanupMaxBatches, 2);
  });

  test('malformed or unbounded values fail closed', () => {
    for (const env of [
      { BULLMQ_COMPLETED_JOB_MAX_COUNT: '0' },
      { BULLMQ_FAILED_JOB_MAX_COUNT: '' },
      { BULLMQ_FAILED_JOB_MAX_AGE_SECONDS: 'forever' },
      { BULLMQ_FAILED_JOB_MAX_COUNT: '-1' },
      { OUTBOX_RETENTION_DAYS: '3' },
      { OUTBOX_RETENTION_DAYS: '30 ' },
      { OUTBOX_CLEANUP_INTERVAL_MS: '1000' },
      { OUTBOX_CLEANUP_BATCH_SIZE: '100000' },
      { OUTBOX_CLEANUP_MAX_BATCHES: '51' },
      { OUTBOX_CLEANUP_MAX_BATCHES: '0' },
    ]) {
      assert.throws(() => resolveRetentionConfig(env), RetentionConfigError, JSON.stringify(env));
    }
  });
});

describe('purgeDeliveredOutbox on PostgreSQL (PGlite)', () => {
  const pg = new PGlite();
  const db = {
    async $executeRaw(query: Prisma.Sql): Promise<number> {
      const result = await pg.query(query.text, query.values as unknown[]);
      return result.affectedRows ?? 0;
    },
  };
  const now = new Date('2026-12-09T00:00:00.000Z');
  const ago = (days: number) => new Date(now.getTime() - days * DAY).toISOString();

  beforeAll(async () => {
    await pg.exec(`
      CREATE TYPE "OutboxStatusEnum" AS ENUM ('PENDING','PROCESSING','PUBLISHED','FAILED','DISCARDED');
      CREATE TABLE outbox_events (
        id text PRIMARY KEY,
        status "OutboxStatusEnum" NOT NULL,
        created_at timestamptz NOT NULL,
        published_at timestamptz
      );`);
  });
  afterAll(async () => {
    await pg.close();
  });

  test('deletes only delivered rows older than the window; FAILED and in-flight rows stay', async () => {
    const rows: [string, string, string, string | null][] = [
      ['old-published', 'PUBLISHED', ago(40), ago(39)],
      ['old-published-no-stamp', 'PUBLISHED', ago(45), null],
      ['recent-published', 'PUBLISHED', ago(40), ago(5)],
      ['at-cutoff', 'PUBLISHED', ago(40), ago(30)],
      ['old-failed', 'FAILED', ago(90), null],
      ['old-pending', 'PENDING', ago(90), null],
      ['old-processing', 'PROCESSING', ago(90), null],
      ['old-discarded', 'DISCARDED', ago(90), null],
    ];
    for (const [id, status, created, published] of rows) {
      await pg.query(
        `INSERT INTO outbox_events (id, status, created_at, published_at) VALUES ($1, $2, $3, $4)`,
        [id, status, created, published]
      );
    }

    const result = await purgeDeliveredOutbox(
      db,
      { outboxRetentionDays: 30, outboxCleanupBatchSize: 1, outboxCleanupMaxBatches: 50 },
      now
    );
    assert.equal(result.deleted, 2);
    // Batch size 1: two deleting batches plus the empty one that ends the run.
    assert.equal(result.batches, 3);

    const left = await pg.query<{ id: string }>(`SELECT id FROM outbox_events ORDER BY id`);
    assert.deepEqual(
      left.rows.map((r) => r.id),
      [
        'at-cutoff',
        'old-discarded',
        'old-failed',
        'old-pending',
        'old-processing',
        'recent-published',
      ]
    );
  });

  test('stops after the batch cap so one run never holds the worker long', async () => {
    for (let i = 0; i < 5; i++) {
      await pg.query(
        `INSERT INTO outbox_events (id, status, created_at, published_at) VALUES ($1, 'PUBLISHED', $2, $2)`,
        [`bulk-${i}`, ago(60)]
      );
    }
    const result = await purgeDeliveredOutbox(
      db,
      { outboxRetentionDays: 30, outboxCleanupBatchSize: 2, outboxCleanupMaxBatches: 2 },
      now
    );
    assert.equal(result.deleted, 4);
    assert.equal(result.batches, 2);
  });
});

describe('OutboxDispatcher queues', () => {
  test('rejects an empty override during worker initialization', async () => {
    const { OutboxDispatcher } = await import('./outbox.dispatcher');
    const previous = process.env.OUTBOX_CLEANUP_BATCH_SIZE;
    process.env.OUTBOX_CLEANUP_BATCH_SIZE = '';
    try {
      assert.throws(() => new OutboxDispatcher({} as never, {} as never), RetentionConfigError);
    } finally {
      if (previous === undefined) delete process.env.OUTBOX_CLEANUP_BATCH_SIZE;
      else process.env.OUTBOX_CLEANUP_BATCH_SIZE = previous;
    }
  });

  test('every BullMQ queue it creates removes finished jobs by bounded age and count', async () => {
    const created: { name: string; opts: { defaultJobOptions?: Record<string, unknown> } }[] = [];
    mock.module('bullmq', () => ({
      Queue: class {
        constructor(name: string, opts: { defaultJobOptions?: Record<string, unknown> }) {
          created.push({ name, opts });
        }
        async close() {}
      },
    }));
    const { OutboxDispatcher } = await import('./outbox.dispatcher');
    const dispatcher = new OutboxDispatcher(
      { REDIS_HOST: 'localhost', REDIS_PORT: 6379 } as never,
      { $executeRaw: async () => 0 } as never
    );
    await dispatcher.onModuleInit();
    try {
      assert.deepEqual(
        new Set(created.map(({ name }) => name)),
        new Set([SMOKE_QUEUE_NAME, NOTIFICATION_QUEUE_NAME])
      );
      for (const { name, opts } of created) {
        const job = opts.defaultJobOptions ?? {};
        for (const key of ['removeOnComplete', 'removeOnFail'] as const) {
          const keep = job[key] as { age?: number; count?: number } | undefined;
          assert.ok(keep && typeof keep === 'object', `${name} ${key} must be bounded`);
          assert.ok(Number.isSafeInteger(keep.age) && keep.age! > 0, `${name} ${key}.age`);
          assert.ok(Number.isSafeInteger(keep.count) && keep.count! > 0, `${name} ${key}.count`);
        }
      }
      assert.deepEqual(await dispatcher.purgeDeliveredOutbox(), { deleted: 0 });
    } finally {
      await dispatcher.onModuleDestroy();
    }
  });
});

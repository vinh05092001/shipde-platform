import { Injectable, Inject, Optional, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import { PrismaService } from '../prisma/prisma.service';
import {
  type AppConfig,
  formatStructuredLog,
  normalizeCorrelationId,
  redactSensitiveData,
  sanitizeErrorMessage,
  getTracer,
  withSpan,
  injectTraceContext,
} from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import {
  SMOKE_QUEUE_NAME,
  QUEUE_SMOKE_EVENT_TYPE,
  NOTIFICATION_QUEUE_NAME,
  NOTIFICATION_EVENT,
  isDeliveryRetryEnvelope,
} from '@shipde/contracts';
import { OutboxStatusEnum, OutboxEvent, Prisma } from '@prisma/client';
import { SmokeJobData } from '../queue/smoke.worker';
import { NotificationJobData } from '../notifications/notifications.worker';
import { NotificationProcessor } from '../notifications/notification.processor';
import { deadLetterUnsentRetry } from '../notifications/notification-email.retry';
import { type SyncDb, dispatchSourceOrderSync } from './source-order-sync';
import {
  type RetentionConfig,
  boundedJobRemoval,
  purgeDeliveredOutbox,
  resolveRetentionConfig,
} from './outbox-retention';

// BullMQ 5 forbids ':' in custom jobId; keep full colon-delimited idempotencyKey in DB & job payload,
// and use deterministic colon-free UUID + attempt generation for BullMQ jobId dedupe.
const notificationJobId = (event: Pick<OutboxEvent, 'id' | 'attempts'>) =>
  `notif-${event.id}-del-${event.attempts}`;

type OutboxClaim = Pick<
  OutboxEvent,
  | 'id'
  | 'event_type'
  | 'payload'
  | 'correlation_id'
  | 'idempotency_key'
  | 'attempts'
  | 'scheduled_at'
>;

@Injectable()
export class OutboxDispatcher implements OnModuleInit, OnModuleDestroy {
  private queue: Queue<SmokeJobData> | null = null;
  private notificationQueue: Queue<NotificationJobData> | null = null;
  private pollInterval: NodeJS.Timeout | null = null;
  private isTickRunning = false;
  private cleanupInterval: NodeJS.Timeout | null = null;
  private isCleanupRunning = false;
  private readonly config: AppConfig;
  /** Risk 5 (P1): bounded BullMQ job retention and delivered-outbox cleanup. */
  readonly retention: RetentionConfig = resolveRetentionConfig();

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly prisma: PrismaService,
    @Optional() private readonly notificationProcessor?: NotificationProcessor
  ) {
    this.config = config;
  }

  async onModuleInit(): Promise<void> {
    const queueOpts = {
      connection: {
        host: this.config.REDIS_HOST,
        port: this.config.REDIS_PORT,
        password: this.config.REDIS_PASSWORD,
      },
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
        // Risk 5 (P1): finished jobs leave Redis after a bounded age/count instead of never.
        ...boundedJobRemoval(this.retention),
      },
    };
    this.queue = new Queue<SmokeJobData>(SMOKE_QUEUE_NAME, queueOpts);
    this.notificationQueue = new Queue<NotificationJobData>(NOTIFICATION_QUEUE_NAME, queueOpts);

    // Serialize interval ticks to prevent overlapping execution (Finding 5)
    // eslint-disable-next-line @typescript-eslint/no-misused-promises -- known debt, see docs/ai-factory/performance-baseline.json
    this.pollInterval = setInterval(async () => {
      if (this.isTickRunning) {
        return;
      }
      this.isTickRunning = true;
      try {
        await this.dispatchPending();
        await this.dispatchPendingNotifications();
        await this.recoverStaleProcessing();
        await this.recoverStaleNotificationProcessing();
        // FEAT-SHP-06 D16: source-order sync events settle in place (no queue, no PROCESSING).
        await dispatchSourceOrderSync(this.prisma as unknown as SyncDb);
      } catch {
        // Errors logged internally in dispatchPending / recoverStaleProcessing
      } finally {
        this.isTickRunning = false;
      }
    }, 1000);

    if (this.retention.outboxCleanupIntervalMs > 0) {
      // eslint-disable-next-line @typescript-eslint/no-misused-promises -- errors are caught inside
      this.cleanupInterval = setInterval(async () => {
        await this.purgeDeliveredOutbox();
      }, this.retention.outboxCleanupIntervalMs);
      this.cleanupInterval.unref?.();
    }
  }

  /**
   * Deletes delivered (PUBLISHED) outbox rows older than OUTBOX_RETENTION_DAYS. FAILED rows stay for
   * the /admin/jobs requeue. Never throws: a failed run is logged and retried on the next interval.
   */
  async purgeDeliveredOutbox(now: Date = new Date()): Promise<{ deleted: number } | null> {
    if (this.isCleanupRunning) return null;
    this.isCleanupRunning = true;
    try {
      const result = await purgeDeliveredOutbox(this.prisma, this.retention, now);
      console.log(
        formatStructuredLog({
          level: 'info',
          service: 'worker',
          message: `Outbox retention removed ${result.deleted} delivered event(s)`,
          metadata: {
            deleted: result.deleted,
            batches: result.batches,
            cutoff: result.cutoff.toISOString(),
            retentionDays: this.retention.outboxRetentionDays,
          },
        })
      );
      return { deleted: result.deleted };
    } catch (err: unknown) {
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'worker',
          message: `Outbox retention run failed: ${sanitizeErrorMessage(err)}`,
        })
      );
      return null;
    } finally {
      this.isCleanupRunning = false;
    }
  }

  getQueue(): Queue<SmokeJobData> {
    if (!this.queue) {
      throw new Error('OutboxDispatcher queue is not initialized');
    }
    return this.queue;
  }

  private async claimDueEvent(
    eventType: typeof QUEUE_SMOKE_EVENT_TYPE | typeof NOTIFICATION_EVENT,
    dueBy: string,
    correlationScope?: string
  ): Promise<OutboxClaim | undefined> {
    const scope =
      correlationScope === undefined
        ? Prisma.empty
        : Prisma.sql`AND correlation_id = ${correlationScope}`;
    // Start visibility for one job at a time and commit before enqueueing it.
    const [event] = await this.prisma.$queryRaw<OutboxClaim[]>(Prisma.sql`
      WITH due AS (
        SELECT id FROM outbox_events
        WHERE event_type = ${eventType} AND status = 'PENDING'
          AND scheduled_at <= ${dueBy}::timestamptz ${scope}
        ORDER BY scheduled_at, id
        LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE outbox_events AS e
      SET status = 'PROCESSING', scheduled_at = ${new Date().toISOString()}::timestamptz
      FROM due WHERE e.id = due.id AND e.status = 'PENDING'
      RETURNING e.id, e.event_type, e.payload, e.correlation_id, e.idempotency_key,
                e.attempts, e.scheduled_at`);
    return event;
  }

  /**
   * Scans for pending outbox events and dispatches them to BullMQ.
   * Guarantees at-least-once dispatch with bounded retries and OpenTelemetry distributed tracing (Finding 10).
   */
  async dispatchPending(
    limit = 10,
    correlationScope?: string
  ): Promise<{ dispatched: number; failed: number }> {
    const tracer = getTracer('shipde-worker');
    return withSpan(tracer, 'outbox.dispatch_pending', async () => {
      const dueBy = new Date().toISOString();
      const batchSize = Number.isSafeInteger(limit) ? Math.min(limit, 100) : 0;
      let dispatched = 0;
      let failed = 0;

      for (let i = 0; i < batchSize; i++) {
        const event = await this.claimDueEvent(QUEUE_SMOKE_EVENT_TYPE, dueBy, correlationScope);
        if (!event) break;
        const correlationId = normalizeCorrelationId(event.correlation_id);
        try {
          const queue = this.getQueue();
          const payloadObj = event.payload as Record<string, unknown>;
          const attemptJobId = `${event.idempotency_key || event.id}-del-${event.attempts}-${Date.now()}`;

          // Inject active trace context into job carrier
          const traceCarrier: Record<string, string> = {};
          injectTraceContext(traceCarrier);

          await queue.add(
            'smoke-job',
            {
              outboxId: event.id,
              smokeId: (payloadObj?.smokeId as string) || event.id,
              correlationId,
              eventType: event.event_type,
              payload: payloadObj,
              idempotencyKey: event.idempotency_key || undefined,
              traceContext: traceCarrier,
            },
            {
              jobId: attemptJobId,
            }
          );

          dispatched++;
          console.log(
            formatStructuredLog({
              level: 'info',
              service: 'worker',
              correlationId,
              message: `Outbox event ${event.id} (${event.event_type}) dispatched to BullMQ queue ${SMOKE_QUEUE_NAME}`,
              metadata: {
                outboxId: event.id,
                eventType: event.event_type,
                queue: SMOKE_QUEUE_NAME,
                jobId: attemptJobId,
              },
            })
          );
        } catch (err: unknown) {
          failed++;
          const errorMessage = sanitizeErrorMessage(err);
          console.error(
            formatStructuredLog({
              level: 'error',
              service: 'worker',
              correlationId,
              message: `Failed to dispatch outbox event ${event.id}: ${errorMessage}`,
              metadata: { outboxId: event.id, error: errorMessage },
            })
          );

          try {
            const nextAttempts = event.attempts + 1;
            const isExhausted = nextAttempts >= 3;
            await this.prisma.outboxEvent.updateMany({
              where: {
                id: event.id,
                status: OutboxStatusEnum.PROCESSING,
                attempts: event.attempts,
                scheduled_at: event.scheduled_at,
              },
              data: {
                status: isExhausted ? OutboxStatusEnum.FAILED : OutboxStatusEnum.PENDING,
                attempts: nextAttempts,
                last_error: errorMessage,
                scheduled_at: new Date(
                  Date.now() + Math.min(1000 * Math.pow(2, nextAttempts), 30000)
                ),
              },
            });
          } catch (updateErr: unknown) {
            console.error(
              formatStructuredLog({
                level: 'error',
                service: 'worker',
                correlationId,
                message: `Failed to revert outbox event ${event.id} status after dispatch failure: ${sanitizeErrorMessage(updateErr)}`,
                metadata: { outboxId: event.id, error: sanitizeErrorMessage(updateErr) },
              })
            );
          }
        }
      }

      return { dispatched, failed };
    });
  }

  /**
   * Recovers records stranded in PROCESSING beyond a visibility window.
   * Includes observed scheduled_at and attempts in the conditional update to prevent regressing
   * fresh claims or concurrent publications (Finding 5).
   */
  async recoverStaleProcessing(
    olderThanMs = 60000
  ): Promise<{ recovered: number; failed: number }> {
    const cutoff = new Date(Date.now() - olderThanMs);
    const staleEvents = await this.prisma.outboxEvent.findMany({
      where: {
        event_type: QUEUE_SMOKE_EVENT_TYPE,
        status: OutboxStatusEnum.PROCESSING,
        scheduled_at: { lte: cutoff },
      },
    });

    let recovered = 0;
    let failed = 0;

    for (const event of staleEvents) {
      const nextAttempts = event.attempts + 1;
      const isExhausted = nextAttempts >= 3;
      // Atomically transition ONLY if still in PROCESSING state with observed scheduled_at and attempts (Finding 5)
      const updateResult = await this.prisma.outboxEvent.updateMany({
        where: {
          id: event.id,
          status: OutboxStatusEnum.PROCESSING,
          scheduled_at: event.scheduled_at,
          attempts: event.attempts,
        },
        data: {
          status: isExhausted ? OutboxStatusEnum.FAILED : OutboxStatusEnum.PENDING,
          attempts: nextAttempts,
          last_error: isExhausted
            ? event.last_error || 'Exhausted processing attempts'
            : 'Recovered from stale processing state',
          scheduled_at: isExhausted
            ? new Date()
            : new Date(Date.now() + Math.min(1000 * Math.pow(2, nextAttempts), 30000)),
        },
      });

      if (updateResult.count > 0) {
        if (isExhausted) {
          failed++;
        } else {
          recovered++;
        }
      }
    }

    return { recovered, failed };
  }

  /**
   * FEAT-COM-09: Dedicated NOTIFICATION_EVENT outbox dispatch preserving smoke dispatcher isolation.
   */
  async dispatchPendingNotifications(
    limit = 10,
    correlationScope?: string
  ): Promise<{ dispatched: number; failed: number }> {
    if (!this.notificationQueue || !Number.isSafeInteger(limit)) {
      return { dispatched: 0, failed: 0 };
    }
    const dueBy = new Date().toISOString();
    let dispatched = 0;
    let failed = 0;

    const batchSize = Math.min(limit, 100);
    for (let i = 0; i < batchSize; i++) {
      const event = await this.claimDueEvent(NOTIFICATION_EVENT, dueBy, correlationScope);
      if (!event) break;
      const correlationId = normalizeCorrelationId(event.correlation_id);
      try {
        const payloadObj = event.payload as Record<string, unknown>;
        const attemptJobId = notificationJobId(event);
        const traceCarrier: Record<string, string> = {};
        injectTraceContext(traceCarrier);

        await this.notificationQueue.add(
          'notification-job',
          {
            outboxId: event.id,
            attempt: event.attempts,
            correlationId,
            eventType: NOTIFICATION_EVENT,
            payload: payloadObj,
            idempotencyKey: event.idempotency_key || undefined,
            traceContext: traceCarrier,
          },
          { jobId: attemptJobId }
        );
        dispatched++;
      } catch (err: unknown) {
        failed++;
        // Redis may have accepted the job without confirming it. Keep this attempt: stale recovery
        // looks the job up and charges the attempt only when the job is missing or finished.
        await this.prisma.outboxEvent.updateMany({
          where: { id: event.id, status: OutboxStatusEnum.PROCESSING, attempts: event.attempts },
          data: { last_error: sanitizeErrorMessage(err) },
        });
      }
    }

    return { dispatched, failed };
  }

  /**
   * Saves a notification outbox row's failed pass. When the row is out of attempts and is a delivery
   * retry, the email it could not send moves to DEAD_LETTER in the same transaction.
   */
  private async finishNotificationAttempt(
    event: OutboxEvent,
    where: Prisma.OutboxEventWhereInput,
    data: Prisma.OutboxEventUpdateManyMutationInput
  ): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.outboxEvent.updateMany({ where, data });
      const payload: unknown = event.payload;
      if (
        count > 0 &&
        data.status === OutboxStatusEnum.FAILED &&
        isDeliveryRetryEnvelope(payload)
      ) {
        await deadLetterUnsentRetry(
          tx,
          payload,
          'RETRY_JOB_EXHAUSTED',
          normalizeCorrelationId(event.correlation_id)
        );
      }
      return count;
    });
  }

  /**
   * Returns claimed notification events to PENDING, but only when their job is lost or finished.
   * BullMQ renews the lock of a running job and requeues a crashed worker's job, so a job that is
   * still queued or running keeps its outbox attempts however long it takes.
   */
  async recoverStaleNotificationProcessing(
    olderThanMs = 60000
  ): Promise<{ recovered: number; failed: number }> {
    const cutoff = new Date(Date.now() - olderThanMs);
    const staleEvents = await this.prisma.outboxEvent.findMany({
      where: {
        event_type: NOTIFICATION_EVENT,
        status: OutboxStatusEnum.PROCESSING,
        scheduled_at: { lte: cutoff },
      },
    });

    let recovered = 0;
    let failed = 0;
    for (const event of staleEvents) {
      // No queue or a failed lookup proves nothing about the job; check again on a later pass.
      if (!this.notificationQueue) continue;
      let jobState: string;
      try {
        jobState = await this.notificationQueue.getJobState(notificationJobId(event));
      } catch {
        continue;
      }
      if (!['completed', 'failed', 'unknown'].includes(jobState)) continue;
      const nextAttempts = event.attempts + 1;
      const isExhausted = nextAttempts >= 3;
      const updatedCount = await this.finishNotificationAttempt(
        event,
        {
          id: event.id,
          status: OutboxStatusEnum.PROCESSING,
          scheduled_at: event.scheduled_at,
          attempts: event.attempts,
        },
        {
          status: isExhausted ? OutboxStatusEnum.FAILED : OutboxStatusEnum.PENDING,
          attempts: nextAttempts,
          last_error: isExhausted
            ? event.last_error || 'Exhausted processing attempts'
            : 'Recovered from stale notification processing state',
          scheduled_at: isExhausted
            ? new Date()
            : new Date(Date.now() + Math.min(1000 * Math.pow(2, nextAttempts), 30000)),
        }
      );
      if (updatedCount > 0) {
        if (isExhausted) failed++;
        else recovered++;
      }
    }

    // FEAT-COM-09 D5: Single canonical caller for recovering stranded IN_FLIGHT email attempts to UNKNOWN
    if (this.notificationProcessor) {
      await this.notificationProcessor.recoverStaleInFlightDeliveries(olderThanMs);
    }

    return { recovered, failed };
  }

  /**
   * Manually resets a FAILED outbox event back to PENDING.
   * Uses an atomic conditional FAILED-to-PENDING claim to prevent republishing completed events (Finding 1).
   * Uses exact match or delimited prefix cleanup to avoid prefix collisions (Finding 4).
   */
  async retryFailed(outboxId: string): Promise<OutboxEvent> {
    // 1. Atomically claim FAILED -> PENDING
    const claim = await this.prisma.outboxEvent.updateMany({
      where: {
        id: outboxId,
        status: OutboxStatusEnum.FAILED,
      },
      data: {
        status: OutboxStatusEnum.PENDING,
        attempts: 0,
        last_error: null,
        scheduled_at: new Date(),
      },
    });

    if (claim.count === 0) {
      const existing = await this.prisma.outboxEvent.findUnique({
        where: { id: outboxId },
      });
      if (!existing) {
        throw new Error(`Outbox event ${outboxId} not found`);
      }
      throw new Error(
        `Cannot retry outbox event ${outboxId} with status ${existing.status}; only FAILED events can be retried`
      );
    }

    // 2. Safely purge retained jobs from BullMQ queue using exact match or delimited prefix (Finding 4)
    try {
      const queue = this.getQueue();
      const existing = await this.prisma.outboxEvent.findUnique({
        where: { id: outboxId },
      });
      if (existing) {
        const baseKey = existing.idempotency_key || existing.id;
        const jobs = await queue.getJobs(['failed', 'completed', 'waiting', 'active', 'delayed']);
        for (const j of jobs) {
          // Exact match or delimited prefix (e.g. order-1-del-... or order-1:...)
          // NEVER match order-10 when baseKey is order-1
          const isExactOrDelimited =
            j.id === baseKey ||
            j.id?.startsWith(`${baseKey}-del-`) ||
            j.id?.startsWith(`${baseKey}:`);
          if (
            isExactOrDelimited ||
            j.data?.outboxId === existing.id ||
            (j.data?.idempotencyKey && j.data.idempotencyKey === baseKey)
          ) {
            await j.remove();
          }
        }
      }
    } catch {
      // Best-effort cleanup
    }

    // Note: The returned record is a best-effort snapshot; the event may be claimed concurrently by dispatchPending().
    const record = await this.prisma.outboxEvent.findUnique({
      where: { id: outboxId },
    });
    if (!record) {
      throw new Error(`Outbox event ${outboxId} not found`);
    }
    return record;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
    if (this.queue) {
      await this.queue.close();
      this.queue = null;
    }
    if (this.notificationQueue) {
      await this.notificationQueue.close();
      this.notificationQueue = null;
    }
  }
}

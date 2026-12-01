import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { NotificationDeliveryStateEnum, OutboxStatusEnum } from '@prisma/client';
import { Queue } from 'bullmq';
import { NOTIFICATION_EVENT, NOTIFICATION_QUEUE_NAME } from '@shipde/contracts';
import { buildFixtureNotificationEnvelope } from '@shipde/testkit';
import { OutboxDispatcher } from '../dispatcher/outbox.dispatcher';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationProcessor } from './notification.processor';
import { NotificationJobData, NotificationsWorker } from './notifications.worker';
import { emailHelpers, withWorkerFixture } from './notifications.integration-support.spec';

/**
 * FEAT-COM-09 outbox to queue (TEST-COM-09-10): only a job proven missing may cost an attempt.
 */
const makeLastGeneration = async (prisma: PrismaService, id: string) =>
  prisma.outboxEvent.update({
    where: { id },
    data: {
      status: OutboxStatusEnum.PENDING,
      attempts: 2,
      scheduled_at: new Date(Date.now() - 1000),
    },
  });

test('TEST-COM-09-10: recovery never takes attempts from a queued or running job', () =>
  withWorkerFixture(async (fx) => {
    const { prisma, config, redisCfg, suffix, createMerchant, createOwner } = fx;
    const m2 = await createMerchant('M2');
    await createOwner(m2.id);
    const ca1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const { readRow } = emailHelpers(fx, m2.id);
    // 4b. TEST-COM-09-10: recovery never takes attempts from a queued or running job, only from a lost one
    const livePrefix = `com09-live-${suffix}`;
    const liveQueue = new Queue(NOTIFICATION_QUEUE_NAME, {
      prefix: livePrefix,
      connection: redisCfg,
    });
    const sends: string[] = [];
    let sendStarted = () => {};
    let releaseSend = () => {};
    const started = new Promise<void>((resolve) => (sendStarted = resolve));
    const released = new Promise<void>((resolve) => (releaseSend = resolve));
    const liveWorker = new NotificationsWorker(
      config,
      prisma,
      new NotificationProcessor(prisma, config, {
        send: async ({ submissionId }) => {
          sends.push(submissionId);
          sendStarted();
          await released;
          return { outcome: 'SENT', providerMessageId: `msg-${submissionId}` };
        },
      })
    );
    const liveEnvelope = buildFixtureNotificationEnvelope('EVT-COM-09-02', {
      merchantId: m2.id,
      sourceId: ca1,
      carrierAccountId: ca1,
      incidentId: 'inc-live-1',
    });
    const [liveRow, lostRow] = await Promise.all(
      ['live', 'lost'].map((name) =>
        prisma.outboxEvent.create({
          data: {
            event_type: NOTIFICATION_EVENT,
            payload: liveEnvelope as object,
            correlation_id: `corr-${name}-${suffix}`,
            idempotency_key: `com09-${name}-${suffix}`,
            // The lost row was claimed, but its job never reached Redis.
            status: name === 'lost' ? OutboxStatusEnum.PROCESSING : OutboxStatusEnum.PENDING,
          },
        })
      )
    );
    const liveDispatcher = new OutboxDispatcher(config, prisma);
    (liveDispatcher as any).notificationQueue = liveQueue;
    const recoverAfterTwoMinutes = async (id: string) => {
      await prisma.outboxEvent.update({
        where: { id },
        data: { scheduled_at: new Date(Date.now() - 120_000) },
      });
      await liveDispatcher.recoverStaleNotificationProcessing();
      const row = await readRow(id);
      return [row.status, row.attempts];
    };
    try {
      await liveDispatcher.dispatchPendingNotifications(50);
      const untouched = [OutboxStatusEnum.PROCESSING, 0];
      assert.deepEqual(await recoverAfterTwoMinutes(liveRow.id), untouched, 'queued job');
      await liveWorker.onModuleInit({ prefix: livePrefix });
      await Promise.race([started, new Promise((r) => setTimeout(r, 10_000).unref())]);
      assert.equal(sends.length, 1, 'The first send must be running');
      assert.deepEqual(await recoverAfterTwoMinutes(liveRow.id), untouched, 'running job');
      assert.deepEqual(await recoverAfterTwoMinutes(lostRow.id), [OutboxStatusEnum.PENDING, 1]);
      releaseSend();
      const liveDeadline = Date.now() + 10_000;
      while (
        (await readRow(liveRow.id)).status !== OutboxStatusEnum.PUBLISHED &&
        Date.now() < liveDeadline
      ) {
        await new Promise((r) => setTimeout(r, 100));
      }
      const published = await readRow(liveRow.id);
      assert.deepEqual([published.status, published.attempts], [OutboxStatusEnum.PUBLISHED, 0]);
      assert.equal(new Set(sends).size, sends.length, 'No submission may be sent twice');
    } finally {
      releaseSend();
      await liveWorker.onModuleDestroy().catch(() => {});
      await liveQueue.obliterate({ force: true }).catch(() => {});
      await liveQueue.close().catch(() => {});
      await prisma.outboxEvent.deleteMany({ where: { id: { in: [liveRow.id, lostRow.id] } } });
    }
  }));

test('TEST-COM-09-10: a lost enqueue reply costs no attempt and sends once', () =>
  withWorkerFixture(async (fx) => {
    const { prisma, config, redisCfg, suffix, createMerchant, createOwner } = fx;
    const m2 = await createMerchant('M2');
    await createOwner(m2.id);
    const { readRow, failOnce, readDelivery, auditsFor } = emailHelpers(fx, m2.id);
    // 4e. TEST-COM-09-10: an unconfirmed enqueue is ambiguous, so only a job proven missing costs an attempt
    const ackPrefix = `com09-ack-${suffix}`;
    const ackQueue = new Queue(NOTIFICATION_QUEUE_NAME, {
      prefix: ackPrefix,
      connection: redisCfg,
    });
    const lostAck = await failOnce('inc-lost-ack');
    let ackSendStarted = () => {};
    let releaseAckSend = () => {};
    const ackStarted = new Promise<void>((resolve) => (ackSendStarted = resolve));
    const ackReleased = new Promise<void>((resolve) => (releaseAckSend = resolve));
    const ackWorker = new NotificationsWorker(
      config,
      prisma,
      new NotificationProcessor(prisma, config, {
        send: async ({ submissionId }) => {
          ackSendStarted();
          await ackReleased;
          return { outcome: 'SENT', providerMessageId: `msg-${submissionId}` };
        },
      })
    );
    const ackDispatcher = new OutboxDispatcher(config, prisma);
    (ackDispatcher as any).notificationQueue = {
      add: async (...args: Parameters<typeof ackQueue.add>) => {
        await ackQueue.add(...args);
        throw new Error('acknowledgment lost');
      },
      getJobState: (id: string) => ackQueue.getJobState(id),
    };
    const ackRow = async () => {
      const row = await readRow(lostAck.retry.id);
      return [row.status, row.attempts];
    };
    const recoverAckRow = async () => {
      await prisma.outboxEvent.update({
        where: { id: lostAck.retry.id },
        data: { scheduled_at: new Date(Date.now() - 120_000) },
      });
      await ackDispatcher.recoverStaleNotificationProcessing();
      return ackRow();
    };
    try {
      const kept = [OutboxStatusEnum.PROCESSING, 2];
      await makeLastGeneration(prisma, lostAck.retry.id);
      await ackDispatcher.dispatchPendingNotifications(50);
      assert.deepEqual(await ackRow(), kept, 'enqueued without acknowledgment');
      assert.deepEqual(await recoverAckRow(), kept, 'waiting without acknowledgment');
      await ackWorker.onModuleInit({ prefix: ackPrefix });
      await Promise.race([ackStarted, new Promise((r) => setTimeout(r, 10_000).unref())]);
      assert.equal(
        (await readDelivery(lostAck.row.id)).state,
        NotificationDeliveryStateEnum.IN_FLIGHT
      );
      assert.deepEqual(await recoverAckRow(), kept, 'sending without acknowledgment');
      releaseAckSend();
      const ackDeadline = Date.now() + 10_000;
      while ((await ackRow())[0] !== OutboxStatusEnum.PUBLISHED && Date.now() < ackDeadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.deepEqual(await ackRow(), [OutboxStatusEnum.PUBLISHED, 2]);
      assert.equal((await readDelivery(lostAck.row.id)).state, NotificationDeliveryStateEnum.SENT);
      assert.ok(
        (await auditsFor(lostAck.row.notification_id)).every(
          (audit) => audit.action !== 'NOTIFICATION_EMAIL_DEAD_LETTERED'
        )
      );
    } finally {
      releaseAckSend();
      await ackWorker.onModuleDestroy().catch(() => {});
      await ackQueue.obliterate({ force: true }).catch(() => {});
      await ackQueue.close().catch(() => {});
      await prisma.outboxEvent.deleteMany({ where: { id: lostAck.retry.id } });
    }
  }));

test('TEST-COM-09-10: a failed job lookup proves nothing, and a missing job costs the attempt', () =>
  withWorkerFixture(async (fx) => {
    const { prisma, config, createMerchant, createOwner } = fx;
    const m2 = await createMerchant('M2');
    await createOwner(m2.id);
    const { readRow, failOnce, readDelivery } = emailHelpers(fx, m2.id);
    // The job never reached Redis. A failed lookup proves nothing; a missing job costs the attempt.
    const neverAdded = await failOnce('inc-never-added');
    await makeLastGeneration(prisma, neverAdded.retry.id);
    let lookup = async (): Promise<string> => {
      throw new Error('Redis is unavailable');
    };
    let inFlightRecoveries = 0;
    const offlineDispatcher = new OutboxDispatcher(config, prisma, {
      recoverStaleInFlightDeliveries: async () => {
        inFlightRecoveries += 1;
        return { recoveredCount: 0 };
      },
    } as unknown as NotificationProcessor);
    (offlineDispatcher as any).notificationQueue = {
      add: async () => {
        throw new Error('Redis is unavailable');
      },
      getJobState: () => lookup(),
    };
    await offlineDispatcher.dispatchPendingNotifications(50);
    await prisma.outboxEvent.update({
      where: { id: neverAdded.retry.id },
      data: { scheduled_at: new Date(Date.now() - 120_000) },
    });
    await offlineDispatcher.recoverStaleNotificationProcessing();
    await new OutboxDispatcher(config, prisma).recoverStaleNotificationProcessing(); // no queue yet
    const afterFailedLookup = await readRow(neverAdded.retry.id);
    assert.deepEqual(
      [afterFailedLookup.status, afterFailedLookup.attempts, inFlightRecoveries],
      [OutboxStatusEnum.PROCESSING, 2, 1]
    );
    lookup = async () => 'unknown';
    await offlineDispatcher.recoverStaleNotificationProcessing();
    assert.equal((await readRow(neverAdded.retry.id)).status, OutboxStatusEnum.FAILED);
    assert.equal(
      (await readDelivery(neverAdded.row.id)).state,
      NotificationDeliveryStateEnum.DEAD_LETTER
    );
    await prisma.outboxEvent.delete({ where: { id: neverAdded.retry.id } });
  }));

test('TEST-COM-09-10: an old dispatcher selection cannot claim a rescheduled row', () =>
  withWorkerFixture(async (fx) => {
    const { prisma, config, suffix, createMerchant } = fx;
    const m2 = await createMerchant('M2');
    const ca1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const { readRow } = emailHelpers(fx, m2.id);
    const liveEnvelope = buildFixtureNotificationEnvelope('EVT-COM-09-02', {
      merchantId: m2.id,
      sourceId: ca1,
      carrierAccountId: ca1,
      incidentId: 'inc-live-1',
    });
    // A dispatcher holding an old selection must not claim a row that was since rescheduled.
    for (const changed of [
      { attempts: 0, scheduled_at: new Date(Date.now() + 3_600_000) },
      { attempts: 1, scheduled_at: new Date(Date.now() - 1000) },
    ]) {
      const staleRow = await prisma.outboxEvent.create({
        data: {
          event_type: NOTIFICATION_EVENT,
          payload: liveEnvelope as object,
          correlation_id: `corr-stale-selection-${suffix}`,
          scheduled_at: new Date(Date.now() - 60_000),
        },
      });
      const staleSelectionPrisma = prisma.$extends({
        query: {
          outboxEvent: {
            findMany: async ({ args, query }) => {
              const rows = await query(args);
              await prisma.outboxEvent.update({ where: { id: staleRow.id }, data: changed });
              return rows;
            },
          },
        },
      }) as unknown as PrismaService;
      const enqueued: string[] = [];
      const staleDispatcher = new OutboxDispatcher(config, staleSelectionPrisma);
      (staleDispatcher as any).notificationQueue = {
        add: async (_name: string, data: NotificationJobData) => enqueued.push(data.outboxId),
      };
      await staleDispatcher.dispatchPendingNotifications(50);
      const unclaimed = await readRow(staleRow.id);
      await prisma.outboxEvent.delete({ where: { id: staleRow.id } });
      assert.ok(!enqueued.includes(staleRow.id), 'An old selection must not be enqueued');
      assert.deepEqual(
        [unclaimed.status, unclaimed.attempts, unclaimed.scheduled_at],
        [OutboxStatusEnum.PENDING, changed.attempts, changed.scheduled_at]
      );
    }
  }));

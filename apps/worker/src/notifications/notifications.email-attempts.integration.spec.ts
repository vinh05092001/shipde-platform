import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  NotificationChannelEnum,
  NotificationDeliveryStateEnum,
  OutboxStatusEnum,
} from '@prisma/client';
import {
  buildDeliveryRetryOutboxKey,
  buildProviderSubmissionId,
  maskNotificationEmail,
} from '@shipde/contracts';
import { buildFixtureNotificationEnvelope } from '@shipde/testkit';
import { OutboxDispatcher } from '../dispatcher/outbox.dispatcher';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationProcessor } from './notification.processor';
import { NotificationJobData, NotificationsWorker } from './notifications.worker';
import { withWorkerFixture } from './notifications.integration-support.spec';

/**
 * FEAT-COM-09 email attempts (TEST-COM-09-10): unknown results, retry backoff, dead letters and crashes.
 */
test('TEST-COM-09-10: an unknown result is never sent again', () =>
  withWorkerFixture(
    async ({ prisma, controlledTransport, processor, createMerchant, createOwner }) => {
      const m2 = await createMerchant('M2');
      const ownerM2 = await createOwner(m2.id);
      const ca1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
      // 3. TEST-COM-09-10: TIMEOUT_UNKNOWN stays UNKNOWN with 1 call (NEVER auto-retried)
      controlledTransport.mode = 'TIMEOUT_UNKNOWN';
      controlledTransport.calls.length = 0;
      const envUnknownEmail = buildFixtureNotificationEnvelope('EVT-COM-09-02', {
        merchantId: m2.id,
        sourceId: ca1,
        carrierAccountId: ca1,
        incidentId: 'inc-timeout-1',
      });
      await processor.processEnvelope(envUnknownEmail, 'corr-w3');
      assert.equal(controlledTransport.calls.length, 1, 'UNKNOWN must NEVER auto-retry');
      const unknownRow = await prisma.notificationChannelDelivery.findFirst({
        where: {
          channel: NotificationChannelEnum.EMAIL,
          notification: {
            merchant_id: m2.id,
            recipient_user_id: ownerM2.id,
            event_type: 'EVT-COM-09-02',
          },
        },
      });
      assert.equal(unknownRow?.state, NotificationDeliveryStateEnum.UNKNOWN);
      assert.ok(unknownRow?.provider_submission_id?.startsWith('com09-email:'));

      // Replaying same event while UNKNOWN must NOT send a second email
      await processor.processEnvelope(envUnknownEmail, 'corr-w3-replay');
      assert.equal(controlledTransport.calls.length, 1);
    }
  ));

test('TEST-COM-09-10: a failed email waits for its backoff, retries once, then is dead-lettered', () =>
  withWorkerFixture(
    async ({ prisma, config, controlledTransport, processor, createMerchant, createOwner }) => {
      const m2 = await createMerchant('M2');
      const ownerM2 = await createOwner(m2.id);
      const ca1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
      // 4. TEST-COM-09-10: FAILED retries up to maxAttempts (2) then escalates to DEAD_LETTER + AuditLog
      controlledTransport.mode = 'FAILED';
      controlledTransport.calls.length = 0;
      const envFailEmail = buildFixtureNotificationEnvelope('EVT-COM-09-02', {
        merchantId: m2.id,
        sourceId: ca1,
        carrierAccountId: ca1,
        incidentId: 'inc-fail-2', // distinct incident_id -> new notice (TEST-COM-09-04)
      });
      const failStartedAt = Date.now();
      await processor.processEnvelope(envFailEmail, 'corr-w4-dead-letter');
      assert.equal(
        controlledTransport.calls.length,
        1,
        'The retry must not run before its backoff'
      );
      const failedRow = await prisma.notificationChannelDelivery.findFirstOrThrow({
        where: {
          channel: NotificationChannelEnum.EMAIL,
          state: NotificationDeliveryStateEnum.FAILED,
          notification: { merchant_id: m2.id },
        },
      });
      const autoRetryKey = buildDeliveryRetryOutboxKey({
        merchantId: m2.id,
        deliveryId: failedRow.id,
        attempt: 2,
        automatic: true,
      });
      const autoRetry = () =>
        prisma.outboxEvent.findUniqueOrThrow({ where: { idempotency_key: autoRetryKey } });
      const scheduled = await autoRetry();
      assert.ok(
        scheduled.scheduled_at.getTime() >= failStartedAt + 90_000,
        'The stored retry must wait the configured backoff'
      );
      const retryJobs: NotificationJobData[] = [];
      const retryDispatcher = new OutboxDispatcher(config, prisma);
      (retryDispatcher as any).notificationQueue = {
        add: async (_name: string, data: NotificationJobData) => {
          if (data.outboxId === scheduled.id) retryJobs.push(data);
        },
        getJobState: async () => 'unknown',
      };
      // Not due yet: a replayed event, the dispatcher and a recovery pass 60 seconds ahead all leave it alone.
      await processor.processEnvelope(envFailEmail, 'corr-w4-replay');
      await retryDispatcher.dispatchPendingNotifications(10);
      await retryDispatcher.recoverStaleNotificationProcessing(-60_000);
      assert.equal(controlledTransport.calls.length, 1);
      assert.equal(retryJobs.length, 0);
      assert.deepEqual(await autoRetry(), scheduled, 'Waiting must not use up outbox attempts');
      // Due: one attempt, even when the job is delivered twice. It is the last one allowed.
      await prisma.outboxEvent.update({
        where: { id: scheduled.id },
        data: { scheduled_at: new Date(Date.now() - 1000) },
      });
      await retryDispatcher.dispatchPendingNotifications(10);
      assert.equal(retryJobs.length, 1);
      // Both deliveries of the job read the FAILED row before either can claim it.
      let readers = 0;
      let releaseReaders = () => {};
      const bothRead = new Promise<void>((resolve) => (releaseReaders = resolve));
      const barrierPrisma = prisma.$extends({
        query: {
          notificationChannelDelivery: {
            findFirst: async ({ args, query }) => {
              const row = await query(args);
              readers += 1;
              if (readers === 2) releaseReaders();
              // Bounded, so a missing second reader fails the assertion below instead of hanging.
              await Promise.race([bothRead, new Promise((r) => setTimeout(r, 10_000).unref())]);
              return row;
            },
          },
        },
      }) as unknown as PrismaService;
      const retryWorker = new NotificationsWorker(
        config,
        prisma,
        new NotificationProcessor(barrierPrisma, config, controlledTransport)
      );
      await Promise.all([retryWorker.handleJob(retryJobs[0]), retryWorker.handleJob(retryJobs[0])]);
      assert.equal(readers, 2);
      assert.deepEqual(
        controlledTransport.calls.map((call) => call.submissionId),
        [1, 2].map((attempt) => buildProviderSubmissionId(failedRow.notification_id, attempt))
      );
      assert.equal((await autoRetry()).status, OutboxStatusEnum.PUBLISHED);
      await prisma.outboxEvent.delete({ where: { id: scheduled.id } });
      const dlRow = await prisma.notificationChannelDelivery.findFirst({
        where: {
          channel: NotificationChannelEnum.EMAIL,
          state: NotificationDeliveryStateEnum.DEAD_LETTER,
          notification: { merchant_id: m2.id },
        },
      });
      assert.ok(dlRow, 'Exhausted FAILED email must escalate to DEAD_LETTER');
      const dlAudit = await prisma.auditLog.findFirst({
        where: { merchant_id: m2.id, action: 'NOTIFICATION_EMAIL_DEAD_LETTERED' },
      });
      assert.ok(dlAudit, 'DEAD_LETTER escalation must record immutable AuditLog');
      assert.equal(dlAudit.actor, 'system');
      assert.deepEqual(dlAudit.new_value, {
        delivery_id: dlRow.id,
        channel: 'email',
        attempts: 2,
        last_error_code: dlRow.last_error_code,
        recipient_email_masked: maskNotificationEmail(ownerM2.email),
        correlation_id: 'corr-w4-dead-letter',
      });
      assert.ok(ownerM2.email && !JSON.stringify(dlAudit).includes(ownerM2.email));
    }
  ));

test('TEST-COM-09-10: a throwing transport and a crashed send both end as UNKNOWN', () =>
  withWorkerFixture(async ({ prisma, config, processor, createMerchant, createOwner }) => {
    const m2 = await createMerchant('M2');
    await createOwner(m2.id);
    const ca1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    // 9. P1 #2: Transport throw transitions IN_FLIGHT -> UNKNOWN + stranded IN_FLIGHT crash recovery -> UNKNOWN (no re-send)
    const throwingTransport = {
      send: async () => {
        throw new Error('Simulated socket hangup after SMTP DATA');
      },
    };
    const crashProcessor = new NotificationProcessor(prisma, config, throwingTransport);
    const envThrow = buildFixtureNotificationEnvelope('EVT-COM-09-02', {
      merchantId: m2.id,
      sourceId: ca1,
      carrierAccountId: ca1,
      incidentId: 'inc-throw-3',
    });
    await crashProcessor.processEnvelope(envThrow, 'corr-throw');
    const thrownDel = await prisma.notificationChannelDelivery.findFirst({
      where: {
        channel: NotificationChannelEnum.EMAIL,
        notification: { merchant_id: m2.id, group_key: `${ca1}:expiring:inc-throw-3` },
      },
    });
    assert.equal(thrownDel?.state, NotificationDeliveryStateEnum.UNKNOWN);
    assert.equal(thrownDel?.last_error_code, 'TRANSPORT_EXCEPTION_UNKNOWN');

    // Simulate worker crash leaving row stranded in IN_FLIGHT -> recoverStaleInFlightDeliveries moves to UNKNOWN
    await prisma.notificationChannelDelivery.update({
      where: { id: thrownDel!.id },
      data: {
        state: NotificationDeliveryStateEnum.IN_FLIGHT,
        updated_at: new Date(Date.now() - 120_000),
      },
    });
    const recRes = await processor.recoverStaleInFlightDeliveries(60_000, new Date());
    assert.ok(recRes.recoveredCount >= 1);
    const recoveredDel = await prisma.notificationChannelDelivery.findUnique({
      where: { id: thrownDel!.id },
    });
    assert.equal(recoveredDel?.state, NotificationDeliveryStateEnum.UNKNOWN);
    assert.equal(recoveredDel?.last_error_code, 'WORKER_CRASH_AMBIGUOUS');
  }));

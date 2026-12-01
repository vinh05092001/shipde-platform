import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { NotificationDeliveryStateEnum, OutboxStatusEnum } from '@prisma/client';
import { buildDeliveryRetryOutboxKey, buildProviderSubmissionId } from '@shipde/contracts';
import { OutboxDispatcher } from '../dispatcher/outbox.dispatcher';
import { NotificationProcessor } from './notification.processor';
import {
  emailHelpers,
  runHttpLeg,
  withWorkerFixture,
} from './notifications.integration-support.spec';

/**
 * FEAT-COM-09 email recovery (TEST-COM-09-10): late provider results and retries that cannot run.
 */
test('TEST-COM-09-10: a late result never changes, or is audited as changing, a recovered row', () =>
  withWorkerFixture(async (fx) => {
    const { prisma, config, processor, createMerchant, createOwner } = fx;
    const m2 = await createMerchant('M2');
    await createOwner(m2.id);
    const { failOnce, readDelivery, auditsFor } = emailHelpers(fx, m2.id);
    for (const [label, operatorReleased] of [
      ['recovered', false],
      ['released', true],
    ] as const) {
      const { row, retry } = await failOnce(`inc-late-${label}`);
      const auditsBefore = (await auditsFor(row.notification_id)).length;
      let stateDuringSend: NotificationDeliveryStateEnum | null = null;
      const lateProcessor = new NotificationProcessor(prisma, config, {
        send: async ({ submissionId }) => {
          // While the provider is still working, recovery gives up on this attempt.
          await prisma.notificationChannelDelivery.update({
            where: { id: row.id },
            data: { updated_at: new Date(Date.now() - 120_000) },
          });
          await processor.recoverStaleInFlightDeliveries();
          stateDuringSend = (await readDelivery(row.id)).state;
          if (operatorReleased) {
            await prisma.notificationChannelDelivery.update({
              where: { id: row.id },
              data: {
                state: NotificationDeliveryStateEnum.PENDING,
                attempts: 3,
                provider_submission_id: buildProviderSubmissionId(row.notification_id, 3),
              },
            });
          }
          return { outcome: 'SENT', providerMessageId: `late-${submissionId}` };
        },
      });
      await lateProcessor.processEnvelope(retry.payload, `corr-late-${label}`);
      assert.equal(stateDuringSend, NotificationDeliveryStateEnum.UNKNOWN);
      const after = await readDelivery(row.id);
      const attempt = operatorReleased ? 3 : 2;
      assert.deepEqual(
        [after.state, after.attempts, after.provider_submission_id, after.provider_message_id],
        [
          operatorReleased
            ? NotificationDeliveryStateEnum.PENDING
            : NotificationDeliveryStateEnum.UNKNOWN,
          attempt,
          buildProviderSubmissionId(row.notification_id, attempt),
          null,
        ]
      );
      const lateAudits = (await auditsFor(row.notification_id)).slice(auditsBefore);
      assert.deepEqual(
        lateAudits.map((audit) => audit.action),
        ['NOTIFICATION_EMAIL_LATE_RESULT_NOT_SAVED']
      );
      const lateValue = lateAudits[0].new_value as Record<string, unknown>;
      assert.equal(lateValue.committed, false);
      assert.equal(
        lateValue.provider_submission_id,
        buildProviderSubmissionId(row.notification_id, 2)
      );
      await prisma.outboxEvent.delete({ where: { id: retry.id } });
    }
  }));

test('TEST-COM-09-10: an unsent retry that can no longer run becomes a recoverable DEAD_LETTER row', () =>
  withWorkerFixture(async (fx) => {
    const { prisma, config, suffix, controlledTransport, processor, createMerchant, createOwner } =
      fx;
    const m2 = await createMerchant('M2');
    const ownerM2 = await createOwner(m2.id);
    const { readRow, failOnce, readDelivery, auditsFor } = emailHelpers(fx, m2.id);
    // 4d. TEST-COM-09-10: an unsent retry that can no longer run becomes a recoverable DEAD_LETTER row
    const exhaustRetry = async (id: string) => {
      await prisma.outboxEvent.update({
        where: { id },
        data: {
          status: OutboxStatusEnum.PROCESSING,
          attempts: 2,
          scheduled_at: new Date(Date.now() - 120_000),
        },
      });
      const lostJobDispatcher = new OutboxDispatcher(config, prisma);
      (lostJobDispatcher as any).notificationQueue = { getJobState: async () => 'unknown' };
      await lostJobDispatcher.recoverStaleNotificationProcessing();
      assert.equal((await readRow(id)).status, OutboxStatusEnum.FAILED);
    };
    const lost = await failOnce('inc-lost-retry');
    controlledTransport.calls.length = 0;
    await exhaustRetry(lost.retry.id);
    const deadLettered = await readDelivery(lost.row.id);
    assert.deepEqual(
      [deadLettered.state, deadLettered.attempts, deadLettered.provider_submission_id],
      [NotificationDeliveryStateEnum.DEAD_LETTER, 1, lost.row.provider_submission_id]
    );
    assert.equal(deadLettered.last_error_code, 'RETRY_JOB_EXHAUSTED');
    assert.equal(
      (await auditsFor(lost.row.notification_id)).filter(
        (audit) => audit.action === 'NOTIFICATION_EMAIL_DEAD_LETTERED'
      ).length,
      1
    );
    // The real API lists it, and the release commits its own live retry row.
    const lostRelease = runHttpLeg({
      merchantId: m2.id,
      ownerUserId: ownerM2.id,
      deliveryId: lost.row.id,
      expectedAttempt: 1,
      expectedSubmissionId: lost.row.provider_submission_id,
      idempotencyKey: `idem-lost-${suffix}`,
    });
    assert.equal(lostRelease.listedState, 'DEAD_LETTER');
    assert.equal(lostRelease.releaseStatus, 200, JSON.stringify(lostRelease.release));
    const operatorRetry = await prisma.outboxEvent.findUniqueOrThrow({
      where: {
        idempotency_key: buildDeliveryRetryOutboxKey({
          merchantId: m2.id,
          deliveryId: lost.row.id,
          attempt: 2,
        }),
      },
    });
    assert.equal(operatorRetry.status, OutboxStatusEnum.PENDING);
    // The old automatic event can neither send nor dead-letter the row the operator released.
    await processor.processEnvelope(lost.retry.payload, 'corr-stale-auto');
    await exhaustRetry(lost.retry.id);
    assert.equal((await readDelivery(lost.row.id)).state, NotificationDeliveryStateEnum.PENDING);
    assert.equal(controlledTransport.calls.length, 0);
    // A released row whose own retry job is lost stays recoverable too.
    await exhaustRetry(operatorRetry.id);
    const releasedLost = await readDelivery(lost.row.id);
    assert.deepEqual(
      [releasedLost.state, releasedLost.attempts],
      [NotificationDeliveryStateEnum.DEAD_LETTER, 2]
    );
    await prisma.outboxEvent.deleteMany({
      where: { id: { in: [lost.retry.id, operatorRetry.id] } },
    });
  }));

test('TEST-COM-09-10: a lowered attempt cap stops a queued retry before any send', () =>
  withWorkerFixture(async (fx) => {
    const { prisma, config, controlledTransport, createMerchant, createOwner } = fx;
    const m2 = await createMerchant('M2');
    await createOwner(m2.id);
    const { failOnce, readDelivery } = emailHelpers(fx, m2.id);
    // The cap is checked again when the retry runs: a lowered cap stops it before any send.
    const capped = await failOnce('inc-lower-cap');
    controlledTransport.calls.length = 0;
    await new NotificationProcessor(
      prisma,
      { ...config, NOTIFICATION_EMAIL_MAX_ATTEMPTS: 1 },
      controlledTransport
    ).processEnvelope(capped.retry.payload, 'corr-lower-cap');
    const cappedRow = await readDelivery(capped.row.id);
    assert.equal(controlledTransport.calls.length, 0);
    assert.deepEqual(
      [cappedRow.state, cappedRow.attempts, cappedRow.provider_submission_id],
      [NotificationDeliveryStateEnum.DEAD_LETTER, 1, capped.row.provider_submission_id]
    );
    await prisma.outboxEvent.delete({ where: { id: capped.retry.id } });
  }));

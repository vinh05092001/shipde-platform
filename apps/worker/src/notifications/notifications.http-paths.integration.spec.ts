import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  NotificationChannelEnum,
  NotificationDeliveryStateEnum,
  OutboxStatusEnum,
  RoleEnum,
} from '@prisma/client';
import {
  NOTIFICATION_EVENT,
  buildDeliveryRetryOutboxKey,
  buildProviderSubmissionId,
} from '@shipde/contracts';
import {
  emailHelpers,
  runHttpLeg,
  withPipeline,
  withWorkerFixture,
} from './notifications.integration-support.spec';

/**
 * FEAT-COM-09 paths that start with a real HTTP request: operator release (TEST-COM-09-10) and the
 * four live producers (TEST-COM-09-01). The email transport is a fixture.
 */
test('TEST-COM-09-10: a release over HTTP at the attempt cap sends exactly once', () =>
  withWorkerFixture(async (fx) => {
    const { prisma, suffix, controlledTransport, processor, createMerchant, createOwner } = fx;
    const m2 = await createMerchant('M2');
    const ownerM2 = await createOwner(m2.id);
    const { failOnce, readDelivery } = emailHelpers(fx, m2.id);
    // Use up both attempts, so the release starts from a dead-lettered row at the cap.
    const { row: failed, retry } = await failOnce('inc-release-at-cap');
    await processor.processEnvelope(retry.payload, 'corr-release-at-cap');
    await prisma.outboxEvent.delete({ where: { id: retry.id } });
    const dlRow = await readDelivery(failed.id);
    assert.deepEqual([dlRow.state, dlRow.attempts], [NotificationDeliveryStateEnum.DEAD_LETTER, 2]);
    await withPipeline(fx, async ({ dispatcher, worker }) => {
      // 8. P1 #1 combined path: real HTTP RELEASE_FOR_RETRY AT configured cap (UNKNOWN attempts=2 ->
      //    reserved attempt=3) -> the outbox row that request committed -> real dispatcher -> BullMQ/Redis
      //    -> NotificationsWorker -> EXACTLY 1 fixture-transport call with the reserved submissionId.
      //    Replays (HTTP same idempotency key, worker same outbox job, processor same envelope) = 0 extra calls.
      //    Transport evidence is fixture-only (ControlledNotificationEmailTransport), not the production adapter.
      controlledTransport.mode = 'SENT';
      controlledTransport.calls.length = 0;
      const atCapAttempt = 2; // equals emailMaxAttempts (2)
      const reservedAttempt = atCapAttempt + 1;
      const atCapSubId = buildProviderSubmissionId(dlRow.notification_id, atCapAttempt);
      const reservedSubId = buildProviderSubmissionId(dlRow.notification_id, reservedAttempt);
      await prisma.notificationChannelDelivery.update({
        where: { id: dlRow.id },
        data: {
          state: NotificationDeliveryStateEnum.UNKNOWN,
          attempts: atCapAttempt,
          provider_submission_id: atCapSubId,
          provider_message_id: null,
        },
      });
      const httpResult = runHttpLeg({
        merchantId: m2.id,
        ownerUserId: ownerM2.id,
        deliveryId: dlRow.id,
        expectedAttempt: atCapAttempt,
        expectedSubmissionId: atCapSubId,
        idempotencyKey: `idem-e2e-release-${suffix}`,
      });
      assert.equal(httpResult.releaseStatus, 200, JSON.stringify(httpResult.release));
      assert.equal(httpResult.release.state, 'PENDING');
      assert.equal(httpResult.release.attempts, reservedAttempt);
      assert.equal(httpResult.release.provider_submission_id, reservedSubId);
      assert.equal(httpResult.replayStatus, 200, 'HTTP replay of the same idempotency key');
      assert.equal(httpResult.replay.attempts, reservedAttempt, 'HTTP replay must not re-reserve');
      // The exact row the HTTP request committed (no manual insert)
      const retryOutboxRow = await prisma.outboxEvent.findUnique({
        where: {
          idempotency_key: buildDeliveryRetryOutboxKey({
            merchantId: m2.id,
            deliveryId: dlRow.id,
            attempt: reservedAttempt,
          }),
        },
      });
      assert.ok(
        retryOutboxRow,
        'RELEASE_FOR_RETRY must have committed its DELIVERY_RETRY outbox row'
      );
      assert.equal(retryOutboxRow.status, OutboxStatusEnum.PENDING);
      assert.equal((retryOutboxRow.payload as any).provider_submission_id, reservedSubId);
      assert.equal(
        await prisma.outboxEvent.count({
          where: {
            idempotency_key: { contains: `delivery-retry` },
            payload: { path: ['delivery_id'], equals: dlRow.id },
          },
        }),
        1,
        'HTTP replay must not commit a second retry outbox row'
      );
      try {
        // The HTTP row keeps its persisted DB-default scheduled_at; poll the real dispatcher (bounded)
        // instead of a single immediate call, so host/DB clock skew cannot make the first pass miss it.
        const dispatchDeadline = Date.now() + 10000;
        let retryDispatched = 0;
        while (retryDispatched < 1 && Date.now() < dispatchDeadline) {
          retryDispatched += (await dispatcher.dispatchPendingNotifications(10)).dispatched;
          if (retryDispatched < 1) await new Promise((r) => setTimeout(r, 200));
        }
        assert.ok(
          retryDispatched >= 1,
          'Real dispatcher must pick up the HTTP-committed retry row'
        );
        const retryDeadline = Date.now() + 10000;
        let retryDone = await prisma.outboxEvent.findUnique({ where: { id: retryOutboxRow.id } });
        while (retryDone?.status !== OutboxStatusEnum.PUBLISHED && Date.now() < retryDeadline) {
          await new Promise((r) => setTimeout(r, 100));
          retryDone = await prisma.outboxEvent.findUnique({ where: { id: retryOutboxRow.id } });
        }
        assert.equal(retryDone?.status, OutboxStatusEnum.PUBLISHED);
        assert.equal(
          controlledTransport.calls.length,
          1,
          'RELEASE_FOR_RETRY at cap must execute exactly 1 provider call'
        );
        assert.equal(controlledTransport.calls[0].submissionId, reservedSubId);
        const sentAfterRetry = await prisma.notificationChannelDelivery.findUnique({
          where: { id: dlRow.id },
        });
        assert.equal(sentAfterRetry?.state, NotificationDeliveryStateEnum.SENT);

        // Replay the same committed outbox job through the real worker entry point -> 0 extra calls
        await worker.handleJob({
          outboxId: retryOutboxRow.id,
          attempt: retryDone?.attempts ?? 1,
          correlationId: 'corr-retry-job-replay',
          eventType: NOTIFICATION_EVENT,
          payload: retryOutboxRow.payload as Record<string, unknown>,
          idempotencyKey: retryOutboxRow.idempotency_key,
        });
        assert.equal(controlledTransport.calls.length, 1, 'Worker job replay must not resend');
        // Replay the same envelope directly in the processor -> 0 extra calls
        await processor.processEnvelope(retryOutboxRow.payload, 'corr-retry-replay');
        assert.equal(controlledTransport.calls.length, 1);
        const stillPublished = await prisma.outboxEvent.findUnique({
          where: { id: retryOutboxRow.id },
        });
        assert.equal(stillPublished?.status, OutboxStatusEnum.PUBLISHED);
      } finally {
        await prisma.outboxEvent.delete({ where: { id: retryOutboxRow.id } }).catch(() => {});
      }
    });
  }));

test('TEST-COM-09-01: all four live producers reach the right recipients', () =>
  withWorkerFixture(async (fx) => {
    const { prisma, suffix, createMerchant } = fx;
    const m4 = await createMerchant('M4');
    await withPipeline(fx, async ({ dispatcher }) => {
      // 8b. TEST-COM-09-01: the four live D1 paths over real HTTP -> the outbox rows they committed
      //     -> real dispatcher -> BullMQ/Redis -> NotificationsWorker -> stored notices.
      //     The email transport is a fixture. Events 02-14 stay fixture evidence.
      const ownerM4 = await prisma.user.create({
        data: {
          merchant_id: m4.id,
          email: `ownerm4.${suffix}@example.invalid`,
          email_verified_at: new Date(),
          full_name: 'Owner M4',
          password_hash: 'hash',
          role: RoleEnum.OWNER,
          status: 'active',
        },
      });
      const live = runHttpLeg({
        merchantId: m4.id,
        ownerUserId: ownerM4.id,
        inviteEmail: `live-invite.${suffix}@example.invalid`,
      });
      assert.deepEqual(live.statuses, [201, 200, 200, 200], JSON.stringify(live));
      const liveOutboxRows = () =>
        prisma.outboxEvent.findMany({
          where: {
            event_type: NOTIFICATION_EVENT,
            payload: { path: ['merchant_id'], equals: m4.id },
          },
        });
      try {
        let liveRows = await liveOutboxRows();
        assert.equal(liveRows.length, 4, 'Each path must commit exactly one outbox row');
        const liveDeadline = Date.now() + 15000;
        while (
          liveRows.some((row) => row.status !== OutboxStatusEnum.PUBLISHED) &&
          Date.now() < liveDeadline
        ) {
          await dispatcher.dispatchPendingNotifications(10);
          await new Promise((r) => setTimeout(r, 200));
          liveRows = await liveOutboxRows();
        }
        assert.deepEqual(
          liveRows.map((row) => [row.status, row.last_error]),
          Array(4).fill([OutboxStatusEnum.PUBLISHED, null])
        );
        const liveNotices = await prisma.notification.findMany({
          where: { merchant_id: m4.id },
          include: { deliveries: true },
        });
        // D4: the affected user and every OWNER.
        assert.deepEqual(
          liveNotices.map((n) => `${n.group_key.split(':')[1]} -> ${n.recipient_user_id}`).sort(),
          [
            `invite_accepted -> ${live.invitedUserId}`,
            `invite_accepted -> ${ownerM4.id}`,
            `invite_sent -> ${ownerM4.id}`,
            `mfa_changed -> ${ownerM4.id}`,
            `password_reset -> ${ownerM4.id}`,
          ].sort()
        );
        for (const notice of liveNotices) {
          assert.equal(notice.event_type, 'EVT-COM-09-01');
          assert.equal(notice.severity, 'HIGH');
          assert.deepEqual(notice.deliveries.map((d) => d.channel).sort(), [
            NotificationChannelEnum.EMAIL,
            NotificationChannelEnum.IN_APP,
          ]);
        }
      } finally {
        await prisma.outboxEvent
          .deleteMany({ where: { payload: { path: ['merchant_id'], equals: m4.id } } })
          .catch(() => {});
      }
    });
  }));

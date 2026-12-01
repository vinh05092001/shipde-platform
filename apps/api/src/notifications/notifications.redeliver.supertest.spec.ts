import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import { NotificationChannelEnum, NotificationDeliveryStateEnum } from '@prisma/client';
import { NOTIFICATION_EVENT, buildProviderSubmissionId } from '@shipde/contracts';
import { withApiFixture } from './notifications.supertest-support.spec';

/**
 * FEAT-COM-09 API: RELEASE_FOR_RETRY and MARK_SENT (TEST-COM-09-10).
 */

test('TEST-COM-09-10: a stale precondition is refused', () =>
  withApiFixture(async ({ app, prisma, owner1Token, nCritical }) => {
    // 5. TEST-COM-09-10: Recovery listing (masked email) + redeliver preconditions (409) + idempotency
    const subId1 = buildProviderSubmissionId(nCritical.id, 1);
    const unknownDelivery = await prisma.notificationChannelDelivery.create({
      data: {
        notification_id: nCritical.id,
        channel: NotificationChannelEnum.EMAIL,
        state: NotificationDeliveryStateEnum.UNKNOWN,
        attempts: 1,
        provider_submission_id: subId1,
        last_error_code: 'PROVIDER_TIMEOUT',
        correlation_id: 'corr-com09-rec',
      },
    });
    // Stale expected_attempt -> 409 STALE_DELIVERY_PRECONDITION
    const staleRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/notification-deliveries/${unknownDelivery.id}/redeliver`)
      .set('Authorization', `Bearer ${owner1Token}`)
      .send({
        expected_attempt: 99,
        expected_provider_submission_id: subId1,
        idempotency_key: 'idem-stale-1',
        resolution: 'RELEASE_FOR_RETRY',
        provider_message_id: null,
      });
    assert.equal(staleRes.status, 409);
    assert.equal(staleRes.body.error.code, 'STALE_DELIVERY_PRECONDITION');
  }));

test('TEST-COM-09-10: a release queues one retry, replays safely and rejects a conflicting reuse', () =>
  withApiFixture(async ({ app, prisma, owner1Token, nCritical }) => {
    // 5. TEST-COM-09-10: Recovery listing (masked email) + redeliver preconditions (409) + idempotency
    const subId1 = buildProviderSubmissionId(nCritical.id, 1);
    const unknownDelivery = await prisma.notificationChannelDelivery.create({
      data: {
        notification_id: nCritical.id,
        channel: NotificationChannelEnum.EMAIL,
        state: NotificationDeliveryStateEnum.UNKNOWN,
        attempts: 1,
        provider_submission_id: subId1,
        last_error_code: 'PROVIDER_TIMEOUT',
        correlation_id: 'corr-com09-rec',
      },
    });
    // Valid RELEASE_FOR_RETRY (concurrent identical pair -> BOTH 200 with same attempt=2 + durable DELIVERY_RETRY outbox row)
    const [releaseRes, concurrentReleaseRes] = await Promise.all([
      request(app.getHttpServer())
        .post(`/api/v1/admin/notification-deliveries/${unknownDelivery.id}/redeliver`)
        .set('Authorization', `Bearer ${owner1Token}`)
        .send({
          expected_attempt: 1,
          expected_provider_submission_id: subId1,
          idempotency_key: 'idem-release-1',
          resolution: 'RELEASE_FOR_RETRY',
          provider_message_id: null,
        }),
      request(app.getHttpServer())
        .post(`/api/v1/admin/notification-deliveries/${unknownDelivery.id}/redeliver`)
        .set('Authorization', `Bearer ${owner1Token}`)
        .send({
          expected_attempt: 1,
          expected_provider_submission_id: subId1,
          idempotency_key: 'idem-release-1',
          resolution: 'RELEASE_FOR_RETRY',
          provider_message_id: null,
        }),
    ]);
    assert.equal(releaseRes.status, 200);
    assert.equal(concurrentReleaseRes.status, 200);
    assert.equal(releaseRes.body.data.state, 'PENDING');
    assert.equal(releaseRes.body.data.attempts, 2);
    assert.equal(concurrentReleaseRes.body.data.attempts, 2);
    assert.equal(
      releaseRes.body.data.provider_submission_id,
      buildProviderSubmissionId(nCritical.id, 2)
    );
    const retryOutbox = await prisma.outboxEvent.findFirst({
      where: {
        event_type: NOTIFICATION_EVENT,
        idempotency_key: { contains: `delivery-retry:${unknownDelivery.id}:2` },
      },
    });
    assert.ok(
      retryOutbox,
      'RELEASE_FOR_RETRY must atomically enqueue durable DELIVERY_RETRY outbox row'
    );

    // Duplicate same idempotency_key + same params -> idempotent replay (does not increment attempts)
    const replayRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/notification-deliveries/${unknownDelivery.id}/redeliver`)
      .set('Authorization', `Bearer ${owner1Token}`)
      .send({
        expected_attempt: 1,
        expected_provider_submission_id: subId1,
        idempotency_key: 'idem-release-1',
        resolution: 'RELEASE_FOR_RETRY',
        provider_message_id: null,
      });
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.body.data.attempts, 2);

    // Same idempotency_key + conflicting params -> 409 IDEMPOTENCY_CONFLICT
    const conflictRes = await request(app.getHttpServer())
      .post(`/api/v1/admin/notification-deliveries/${unknownDelivery.id}/redeliver`)
      .set('Authorization', `Bearer ${owner1Token}`)
      .send({
        expected_attempt: 1,
        expected_provider_submission_id: subId1,
        idempotency_key: 'idem-release-1',
        resolution: 'MARK_SENT',
        provider_message_id: 'msg-conflict',
      });
    assert.equal(conflictRes.status, 409);
    assert.equal(conflictRes.body.error.code, 'IDEMPOTENCY_CONFLICT');
  }));

test('TEST-COM-09-10: MARK_SENT closes the row, sends nothing and is audited once', () =>
  withApiFixture(async ({ app, prisma, owner1Token, nMedium }) => {
    // MARK_SENT closes the row with the operator's evidence and sends nothing: no retry row, no new attempt.
    const subIdMark = buildProviderSubmissionId(nMedium.id, 1);
    const markDelivery = await prisma.notificationChannelDelivery.create({
      data: {
        notification_id: nMedium.id,
        channel: NotificationChannelEnum.EMAIL,
        state: NotificationDeliveryStateEnum.UNKNOWN,
        attempts: 1,
        provider_submission_id: subIdMark,
        last_error_code: 'PROVIDER_TIMEOUT',
        correlation_id: 'corr-com09-mark',
      },
    });
    const redeliverPath = `/api/v1/admin/notification-deliveries/${markDelivery.id}/redeliver`;
    const markBody = {
      expected_attempt: 1,
      expected_provider_submission_id: subIdMark,
      idempotency_key: 'idem-mark-1',
      resolution: 'MARK_SENT',
      provider_message_id: 'msg-mark-1',
    };
    const readMarked = () =>
      prisma.notificationChannelDelivery.findUniqueOrThrow({ where: { id: markDelivery.id } });
    const redeliver = (body: object) =>
      request(app.getHttpServer())
        .post(redeliverPath)
        .set('Authorization', `Bearer ${owner1Token}`)
        .send(body);
    const marked = await redeliver(markBody);
    const markedReplay = await redeliver(markBody);
    for (const res of [marked, markedReplay]) {
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.data.state, 'SENT');
    }
    const releaseAfterMark = await redeliver({
      ...markBody,
      idempotency_key: 'idem-mark-2',
      resolution: 'RELEASE_FOR_RETRY',
      provider_message_id: null,
    });
    assert.equal(releaseAfterMark.status, 409);
    const markedRow = await readMarked();
    assert.deepEqual(
      [
        markedRow.state,
        markedRow.attempts,
        markedRow.provider_submission_id,
        markedRow.provider_message_id,
      ],
      [NotificationDeliveryStateEnum.SENT, 1, subIdMark, 'msg-mark-1']
    );
    assert.ok(markedRow.sent_at);
    assert.equal(
      await prisma.outboxEvent.count({
        where: { payload: { path: ['delivery_id'], equals: markDelivery.id } },
      }),
      0,
      'MARK_SENT must not queue a send'
    );
    assert.equal(
      await prisma.auditLog.count({
        where: { entity_id: markDelivery.id, action: 'NOTIFICATION_DELIVERY_MARKED_SENT' },
      }),
      1,
      'A replay must not add a second audit entry'
    );
  }));

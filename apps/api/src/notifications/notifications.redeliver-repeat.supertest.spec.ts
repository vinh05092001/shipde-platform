import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import { NotificationChannelEnum, NotificationDeliveryStateEnum } from '@prisma/client';
import { buildProviderSubmissionId } from '@shipde/contracts';
import { ApiFixture, withApiFixture } from './notifications.supertest-support.spec';

/**
 * FEAT-COM-09 API: a new idempotency key is a repeat only of a resolution that was recorded for the
 * row's current attempt and submission (TEST-COM-09-10, D5).
 */

async function seedDelivery(
  { app, prisma, owner1Token }: ApiFixture,
  notificationId: string,
  state: NotificationDeliveryStateEnum
) {
  const { id } = await prisma.notificationChannelDelivery.create({
    data: {
      notification_id: notificationId,
      channel: NotificationChannelEnum.EMAIL,
      state,
      attempts: 1,
      provider_submission_id: buildProviderSubmissionId(notificationId, 1),
      correlation_id: 'corr-com09-repeat',
    },
  });
  const setState = (next: NotificationDeliveryStateEnum) =>
    prisma.notificationChannelDelivery.update({ where: { id }, data: { state: next } });
  const send = (
    key: string,
    resolution: 'RELEASE_FOR_RETRY' | 'MARK_SENT',
    attempt: number,
    messageId: string | null = null,
    submissionId = buildProviderSubmissionId(notificationId, attempt)
  ) =>
    request(app.getHttpServer())
      .post(`/api/v1/admin/notification-deliveries/${id}/redeliver`)
      .set('Authorization', `Bearer ${owner1Token}`)
      .send({
        expected_attempt: attempt,
        expected_provider_submission_id: submissionId,
        idempotency_key: key,
        resolution,
        provider_message_id: messageId,
      });
  const effects = async () => ({
    row: await prisma.notificationChannelDelivery.findUniqueOrThrow({ where: { id } }),
    receipts: await prisma.notificationRedeliverIdempotency.count({ where: { delivery_id: id } }),
    outbox: await prisma.outboxEvent.count({
      where: { payload: { path: ['delivery_id'], equals: id } },
    }),
    audits: await prisma.auditLog.count({ where: { entity_id: id } }),
  });
  const assertStale = async (call: () => ReturnType<typeof send>) => {
    const before = await effects();
    const res = await call();
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal(res.body.error.code, 'STALE_DELIVERY_PRECONDITION');
    assert.deepEqual(await effects(), before, 'A refused request must write nothing');
  };
  return { setState, send, effects, assertStale };
}

test('TEST-COM-09-10: a delayed release with a new key cannot pass as a repeat of a newer one', () =>
  withApiFixture(async (fx) => {
    const { PENDING, IN_FLIGHT, UNKNOWN } = NotificationDeliveryStateEnum;
    const d = await seedDelivery(fx, fx.nCritical.id, UNKNOWN);
    assert.equal((await d.send('release-1', 'RELEASE_FOR_RETRY', 1)).status, 200);
    await d.setState(UNKNOWN);
    assert.equal((await d.send('release-2', 'RELEASE_FOR_RETRY', 2)).status, 200);
    const released = await d.effects();
    assert.equal(released.row.attempts, 3);

    for (const state of [PENDING, IN_FLIGHT]) {
      await d.setState(state);
      await d.assertStale(() => d.send(`delayed-${state}`, 'RELEASE_FOR_RETRY', 1));

      // The release that produced attempt 3 may be repeated, with its own values or the current ones.
      for (const attempt of [2, 3]) {
        const repeat = await d.send(`repeat-${state}-${attempt}`, 'RELEASE_FOR_RETRY', attempt);
        assert.equal(repeat.status, 200, JSON.stringify(repeat.body));
        assert.deepEqual([repeat.body.data.state, repeat.body.data.attempts], [state, 3]);
      }
    }
    const after = await d.effects();
    assert.deepEqual([after.outbox, after.audits], [released.outbox, released.audits]);

    // The original key still replays its stored result.
    const replay = await d.send('release-1', 'RELEASE_FOR_RETRY', 1);
    assert.deepEqual([replay.status, replay.body.data.attempts], [200, 2]);
  }));

test('TEST-COM-09-10: a row no operator released or closed has nothing to repeat', () =>
  withApiFixture(async (fx) => {
    const { PENDING, IN_FLIGHT, SENT } = NotificationDeliveryStateEnum;
    const d = await seedDelivery(fx, fx.nCritical.id, PENDING);
    for (const state of [PENDING, IN_FLIGHT]) {
      await d.setState(state);
      await d.assertStale(() => d.send(`ordinary-${state}`, 'RELEASE_FOR_RETRY', 1));
    }
    await d.setState(SENT);
    await d.assertStale(() => d.send('sent-stale', 'MARK_SENT', 1, null, 'another-submission'));
    await d.assertStale(() => d.send('sent-current', 'MARK_SENT', 1));
  }));

test('TEST-COM-09-10: only the same MARK_SENT evidence can be repeated with a new key', () =>
  withApiFixture(async (fx) => {
    const d = await seedDelivery(fx, fx.nMedium.id, NotificationDeliveryStateEnum.UNKNOWN);
    assert.equal((await d.send('mark-1', 'MARK_SENT', 1, 'msg-1')).status, 200);
    const marked = await d.effects();

    const repeat = await d.send('mark-2', 'MARK_SENT', 1, 'msg-1');
    assert.equal(repeat.status, 200, JSON.stringify(repeat.body));
    assert.equal(repeat.body.data.provider_message_id, 'msg-1');
    const repeated = await d.effects();
    assert.deepEqual([repeated.row, repeated.audits], [marked.row, marked.audits]);

    await d.assertStale(() => d.send('mark-other', 'MARK_SENT', 1, 'msg-2'));
    await d.assertStale(() => d.send('mark-stale', 'MARK_SENT', 1, 'msg-1', 'another-submission'));
  }));

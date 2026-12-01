import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { format } from 'node:util';
import { OutboxStatusEnum } from '@prisma/client';
import { NOTIFICATION_EVENT, maskNotificationEmail } from '@shipde/contracts';
import { buildFixtureNotificationEnvelope } from '@shipde/testkit';
import { withPipeline, withWorkerFixture } from './notifications.integration-support.spec';

/**
 * FEAT-COM-09 AC13: a security event keeps its correlation ID in safe audits and logs, and
 * recognizable test values stay out of the audits, notices, deliveries, errors and logs.
 */
test('TEST-COM-09-13: a security event leaves safe audits, notices, errors and logs', async (t) => {
  const logs: string[] = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    t.mock.method(console, level, (...args: unknown[]) => void logs.push(format(...args)));
  }
  await withWorkerFixture(async (fx) => {
    const { prisma, suffix } = fx;
    const merchant = await fx.createMerchant('A');
    const owner = await fx.createOwner(merchant.id);
    const marker = `synthetic-private-${suffix}`;
    const correlationIds = { good: `corr-sec-good-${suffix}`, bad: `corr-sec-bad-${suffix}` };
    const envelope = buildFixtureNotificationEnvelope('EVT-COM-09-01', {
      merchantId: merchant.id,
      sourceId: `inv-audit-${suffix}`,
      affectedUserId: owner.id,
    });
    // The contract refuses unknown fields, so the marker must go no further than this payload.
    const refused = { ...envelope, payload: { ...envelope.payload, note: marker } };
    const createRow = (name: 'good' | 'bad', payload: unknown) =>
      prisma.outboxEvent.create({
        data: {
          event_type: NOTIFICATION_EVENT,
          payload: payload as any,
          correlation_id: correlationIds[name],
          idempotency_key: `com09:test:audit:${name}:${suffix}`,
          status: OutboxStatusEnum.PENDING,
          scheduled_at: new Date(Date.now() - 60_000),
        },
      });
    const good = await createRow('good', envelope);
    const bad = await createRow('bad', refused);
    const readRow = (id: string) => prisma.outboxEvent.findUniqueOrThrow({ where: { id } });

    await withPipeline(fx, async ({ dispatcher }) => {
      await dispatcher.dispatchPendingNotifications(10);
      const finished = async () =>
        (await readRow(good.id)).status === OutboxStatusEnum.PUBLISHED &&
        (await readRow(bad.id)).status === OutboxStatusEnum.FAILED;
      const deadline = Date.now() + 10_000;
      while (!(await finished()) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
      assert.ok(await finished(), 'The valid event is published and the refused one fails');
    });

    const notices = await prisma.notification.findMany({ where: { merchant_id: merchant.id } });
    assert.equal(notices.length, 1, 'The refused event creates no notice');
    const deliveries = await prisma.notificationChannelDelivery.findMany({
      where: { notification_id: notices[0].id },
    });
    assert.equal(deliveries.length, 2);
    for (const delivery of deliveries) {
      assert.equal(delivery.correlation_id, correlationIds.good);
    }

    const audits = await prisma.auditLog.findMany({ where: { merchant_id: merchant.id } });
    assert.equal(audits.length, 2, 'One audit for each channel');
    for (const audit of audits) {
      assert.equal(audit.action, 'NOTIFICATION_PROTECTED_DISPATCHED');
      assert.equal(audit.actor, 'system');
      assert.equal(audit.user_id, null);
      assert.equal(audit.entity_id, notices[0].id);
    }
    const auditFor = (channel: string) =>
      audits.find((audit) => (audit.new_value as any).channel === channel)?.new_value;
    const common = {
      event_type: 'EVT-COM-09-01',
      outcome: 'SENT',
      correlation_id: correlationIds.good,
    };
    assert.deepEqual(auditFor('in_app'), {
      ...common,
      channel: 'in_app',
      recipient_user_id: owner.id,
    });
    assert.deepEqual(auditFor('email'), {
      ...common,
      channel: 'email',
      recipient_email_masked: maskNotificationEmail(owner.email),
    });

    const refusedRow = await readRow(bad.id);
    assert.equal(refusedRow.correlation_id, correlationIds.bad);
    assert.ok(refusedRow.last_error, 'The refusal is recorded');
    assert.ok(
      logs.some((line) => line.includes(correlationIds.good)),
      'The worker log keeps the correlation ID'
    );
    const visible = JSON.stringify([audits, notices, deliveries, refusedRow.last_error, logs]);
    for (const value of [marker, owner.email]) {
      assert.ok(value && !visible.includes(value), 'A private test value was stored or logged');
    }
  });
});

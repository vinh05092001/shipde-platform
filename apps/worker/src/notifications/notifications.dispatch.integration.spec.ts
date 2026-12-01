import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { OutboxStatusEnum, RoleEnum } from '@prisma/client';
import {
  NOTIFICATION_EVENT,
  buildNotificationOutboxKey,
  validateNotificationEnvelope,
} from '@shipde/contracts';
import { buildFixtureNotificationEnvelope } from '@shipde/testkit';
import { withPipeline, withWorkerFixture } from './notifications.integration-support.spec';

/**
 * FEAT-COM-09 real dispatcher, BullMQ/Redis and worker: one notice per event, none from an old job.
 */
test('TEST-COM-09-04: a real dispatch creates one notice, and a replay adds none', () =>
  withWorkerFixture(async (fx) => {
    const { prisma, suffix, createMerchant, createOwner } = fx;
    const m2 = await createMerchant('M2');
    const ownerM2 = await createOwner(m2.id);
    const liveOutboxKey = buildNotificationOutboxKey({
      merchantId: m2.id,
      eventType: 'EVT-COM-09-01',
      sourceFingerprint: `${ownerM2.id}:invite_sent:inv-disp-${suffix}`,
    });
    assert.ok(liveOutboxKey.includes(':'), 'DB outbox key preserves canonical colon format');
    const outboxRow = await prisma.outboxEvent.create({
      data: {
        event_type: NOTIFICATION_EVENT,
        payload: buildFixtureNotificationEnvelope('EVT-COM-09-01', {
          merchantId: m2.id,
          sourceId: `inv-disp-${suffix}`,
          affectedUserId: ownerM2.id,
        }) as any,
        correlation_id: 'corr-disp-live',
        idempotency_key: liveOutboxKey,
        status: OutboxStatusEnum.PENDING,
        scheduled_at: new Date(Date.now() - 60_000),
      },
    });
    await withPipeline(fx, async ({ dispatcher, worker }) => {
      // Dispatch through REAL BullMQ Queue -> Redis (proves colon-free jobId accepted by BullMQ 5)
      const dispRes = await dispatcher.dispatchPendingNotifications(10);
      assert.ok(
        dispRes.dispatched >= 1,
        `Expected real BullMQ dispatch >= 1, got ${JSON.stringify(dispRes)}`
      );

      // Bounded wait for real NotificationsWorker to consume from Redis & mark PUBLISHED
      const deadline = Date.now() + 10000;
      let publishedRow = await prisma.outboxEvent.findUnique({ where: { id: outboxRow.id } });
      while (publishedRow?.status !== OutboxStatusEnum.PUBLISHED && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
        publishedRow = await prisma.outboxEvent.findUnique({ where: { id: outboxRow.id } });
      }
      assert.equal(
        publishedRow?.status,
        OutboxStatusEnum.PUBLISHED,
        `Expected real Redis/BullMQ worker to mark outbox PUBLISHED, got ${publishedRow?.status}`
      );

      // Replay / stale generation must produce zero side effects -> still exactly 1 notification row
      await worker.handleJob({
        outboxId: outboxRow.id,
        attempt: 0,
        correlationId: 'corr-disp-live-replay',
        eventType: NOTIFICATION_EVENT,
        payload: outboxRow.payload as Record<string, unknown>,
        idempotencyKey: liveOutboxKey,
      });
      const liveNoticeCount = await prisma.notification.count({
        where: {
          merchant_id: m2.id,
          recipient_user_id: ownerM2.id,
          event_type: 'EVT-COM-09-01',
          source_id: `inv-disp-${suffix}`,
        },
      });
      assert.equal(
        liveNoticeCount,
        1,
        'Expected exactly one notification row after real dispatch + replay'
      );
    });
  }));

test('TEST-COM-09-04: a job from an old outbox attempt has no side effects', () =>
  withWorkerFixture(async (fx) => {
    const { prisma, suffix, createMerchant, createOwner } = fx;
    const m2 = await createMerchant('M2');
    const ownerM2 = await createOwner(m2.id);
    await withPipeline(fx, async ({ worker }) => {
      // Stale generation (attempt=0 while DB row is PROCESSING at attempt=1) must not publish or create notice
      const staleOutboxRow = await prisma.outboxEvent.create({
        data: {
          event_type: NOTIFICATION_EVENT,
          payload: buildFixtureNotificationEnvelope('EVT-COM-09-01', {
            merchantId: m2.id,
            sourceId: `inv-stale-${suffix}`,
            affectedUserId: ownerM2.id,
          }) as any,
          correlation_id: 'corr-stale-gen',
          idempotency_key: buildNotificationOutboxKey({
            merchantId: m2.id,
            eventType: 'EVT-COM-09-01',
            sourceFingerprint: `${ownerM2.id}:invite_sent:inv-stale-${suffix}`,
          }),
          status: OutboxStatusEnum.PROCESSING,
          attempts: 1,
        },
      });
      try {
        await worker.handleJob({
          outboxId: staleOutboxRow.id,
          attempt: 0,
          correlationId: 'corr-stale-gen',
          eventType: NOTIFICATION_EVENT,
          payload: staleOutboxRow.payload as Record<string, unknown>,
        });
        const stillProcessing = await prisma.outboxEvent.findUnique({
          where: { id: staleOutboxRow.id },
        });
        assert.equal(stillProcessing?.status, OutboxStatusEnum.PROCESSING);
        const staleNoticeCount = await prisma.notification.count({
          where: { merchant_id: m2.id, source_id: `inv-stale-${suffix}` },
        });
        assert.equal(staleNoticeCount, 0, 'Stale generation job must produce zero side effects');
      } finally {
        await prisma.outboxEvent.delete({ where: { id: staleOutboxRow.id } }).catch(() => {});
      }
    });
  }));

const REVISION_CASES = [
  { event: 'EVT-COM-09-03', field: 'inputRevision' },
  { event: 'EVT-COM-09-09', field: 'importRevision' },
] as const;

for (const { event, field } of REVISION_CASES) {
  test(`AC05: each ${event} ${field} creates its own notice, and a duplicate adds none`, () =>
    withWorkerFixture(async (fx) => {
      const { prisma, suffix } = fx;
      const merchant = await fx.createMerchant('R');
      const recipient = await fx.createUser(merchant.id, 'ops', {
        role: RoleEnum.OPS_CSKH,
        store_scopes: ['*'],
      });
      const sourceId = `src-rev-${suffix}`;
      const expectedKeys = [`${sourceId}:1`, `${sourceId}:2`];
      const envelopes = [1, 2].map((revision) =>
        buildFixtureNotificationEnvelope(event, {
          merchantId: merchant.id,
          sourceId,
          [field]: revision,
        })
      );
      const readNotices = () =>
        prisma.notification.findMany({
          where: { merchant_id: merchant.id },
          orderBy: { group_key: 'asc' },
          select: { event_type: true, group_key: true, recipient_user_id: true, source_id: true },
        });
      const expectedNotices = expectedKeys.map((group_key) => ({
        event_type: event,
        group_key,
        recipient_user_id: recipient.id,
        source_id: sourceId,
      }));

      const rowData = envelopes.map((envelope, i) => {
        const { sourceFingerprint } = validateNotificationEnvelope(envelope);
        assert.equal(sourceFingerprint, expectedKeys[i]);
        return {
          event_type: NOTIFICATION_EVENT,
          payload: envelope as any,
          correlation_id: `corr-rev-${i + 1}-${suffix}`,
          idempotency_key: buildNotificationOutboxKey({
            merchantId: merchant.id,
            eventType: event,
            sourceFingerprint: expectedKeys[i],
          }),
          status: OutboxStatusEnum.PENDING,
          scheduled_at: new Date(Date.now() - 60_000),
        };
      });
      // D6: the outbox accepts both revisions, but not the same revision twice
      const ids: string[] = [];
      for (const data of rowData) ids.push((await prisma.outboxEvent.create({ data })).id);
      await assert.rejects(prisma.outboxEvent.create({ data: rowData[0] }), { code: 'P2002' });

      await withPipeline(fx, async ({ dispatcher }) => {
        const deliver = async (rowIds: string[]) => {
          await dispatcher.dispatchPendingNotifications(10);
          const countPublished = () =>
            prisma.outboxEvent.count({
              where: { id: { in: rowIds }, status: OutboxStatusEnum.PUBLISHED },
            });
          const deadline = Date.now() + 10_000;
          while ((await countPublished()) < rowIds.length && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 100));
          }
          assert.equal(await countPublished(), rowIds.length, 'Every event must be published');
        };
        await deliver(ids);
        assert.deepEqual(await readNotices(), expectedNotices);

        // D5: a new transport event for the same revision has its own outbox key, so only the
        // notice key can stop a second notice
        const repeatIds: string[] = [];
        for (const data of rowData) {
          const repeat = { ...data, idempotency_key: `${data.idempotency_key}:repeat` };
          repeatIds.push((await prisma.outboxEvent.create({ data: repeat })).id);
        }
        await deliver(repeatIds);
        assert.deepEqual(await readNotices(), expectedNotices);
      });
    }));
}

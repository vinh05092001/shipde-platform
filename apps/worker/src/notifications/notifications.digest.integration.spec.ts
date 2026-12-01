import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { RoleEnum } from '@prisma/client';
import { buildFixtureNotificationEnvelope } from '@shipde/testkit';
import { createDigestRecipient, withWorkerFixture } from './notifications.integration-support.spec';

/**
 * FEAT-COM-09 digests (TEST-COM-09-04, TEST-COM-09-11): every event counts once, in one row per window.
 */
test('TEST-COM-09-11: a digest counts each outbox event once', () =>
  withWorkerFixture(async (fx) => {
    const { prisma, processor, createMerchant } = fx;
    const m2 = await createMerchant('M2');
    const { acctM2 } = await createDigestRecipient(fx, m2.id);
    // 10. P1 #4: Durable digest replay deduplication (same outboxId = no double-count; distinct outboxId = increment)
    const envDigest1 = buildFixtureNotificationEnvelope('EVT-COM-09-10', {
      merchantId: m2.id,
      digestWindow: '2026-11-28',
      queueRevision: 1,
    });
    await processor.processEnvelope(envDigest1, 'corr-d1', new Date(), 'outbox-digest-1');
    // Replay exact same outboxId -> digest_count MUST stay 1
    await processor.processEnvelope(envDigest1, 'corr-d1-replay', new Date(), 'outbox-digest-1');
    const dAfterReplay = await prisma.notification.findFirst({
      where: { merchant_id: m2.id, recipient_user_id: acctM2.id, event_type: 'EVT-COM-09-10' },
    });
    assert.equal(
      dAfterReplay?.digest_count,
      1,
      'Replaying same outboxId must not increment digest_count'
    );
    // Distinct event in same digest window -> digest_count increments to 2
    const envDigest2 = buildFixtureNotificationEnvelope('EVT-COM-09-10', {
      merchantId: m2.id,
      digestWindow: '2026-11-28',
      queueRevision: 2,
    });
    await processor.processEnvelope(envDigest2, 'corr-d2', new Date(), 'outbox-digest-2');
    const dAfterSecond = await prisma.notification.findFirst({
      where: { merchant_id: m2.id, recipient_user_id: acctM2.id, event_type: 'EVT-COM-09-10' },
    });
    assert.equal(
      dAfterSecond?.digest_count,
      2,
      'Distinct event in same digest window must increment digest_count'
    );
  }));

test('TEST-COM-09-11: concurrent first events share one digest row and both count', () =>
  withWorkerFixture(async (fx) => {
    const { suffix, processor, createMerchant } = fx;
    const m2 = await createMerchant('M2');
    const { digestGroupRow } = await createDigestRecipient(fx, m2.id);
    // Concurrent first contributions into a NEW digest group: two distinct outbox events race to
    // create the group row; exactly one row must exist and both contributions must count.
    const envRaceA = buildFixtureNotificationEnvelope('EVT-COM-09-10', {
      merchantId: m2.id,
      digestWindow: '2026-11-29',
      queueRevision: 3,
    });
    const envRaceB = buildFixtureNotificationEnvelope('EVT-COM-09-10', {
      merchantId: m2.id,
      digestWindow: '2026-11-29',
      queueRevision: 4,
    });
    await Promise.all([
      processor.processEnvelope(envRaceA, 'corr-race-a', new Date(), `outbox-race-a-${suffix}`),
      processor.processEnvelope(envRaceB, 'corr-race-b', new Date(), `outbox-race-b-${suffix}`),
    ]);
    const raceRows = await digestGroupRow('2026-11-29');
    assert.equal(raceRows.length, 1, 'Concurrent first contributions must share one group row');
    assert.equal(
      raceRows[0].digest_count,
      2,
      'Two distinct concurrent first contributions must both count'
    );
  }));

test('TEST-COM-09-11: one event delivered twice at once counts once', () =>
  withWorkerFixture(async (fx) => {
    const { suffix, processor, createMerchant } = fx;
    const m2 = await createMerchant('M2');
    const { digestGroupRow } = await createDigestRecipient(fx, m2.id);
    // Same outbox event delivered twice concurrently into a NEW group: counted exactly once.
    const envSame = buildFixtureNotificationEnvelope('EVT-COM-09-10', {
      merchantId: m2.id,
      digestWindow: '2026-11-30',
      queueRevision: 5,
    });
    await Promise.all([
      processor.processEnvelope(envSame, 'corr-same-1', new Date(), `outbox-same-${suffix}`),
      processor.processEnvelope(envSame, 'corr-same-2', new Date(), `outbox-same-${suffix}`),
    ]);
    const sameRows = await digestGroupRow('2026-11-30');
    assert.equal(sameRows.length, 1, 'Concurrent replay must not create a second group row');
    assert.equal(sameRows[0].digest_count, 1, 'Concurrent replay of one outbox event counts once');
  }));

test('TEST-COM-09-04: a replay across midnight adds no notice', () =>
  withWorkerFixture(async ({ prisma, suffix, processor, createMerchant, createUser }) => {
    const m1 = await createMerchant('M1');
    const whA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const whUserA = await createUser(m1.id, 'wha', {
      role: RoleEnum.WAREHOUSE,
      warehouse_scopes: [whA],
    });
    // Cross-midnight replay for EVT-COM-09-08 with digest_window: null must stay 1 row & digest_count=1.
    // Recipient timezone is the schema default Asia/Ho_Chi_Minh (UTC+7): 16:55Z/17:05Z are 23:55/00:05 local.
    const envReturnNull = buildFixtureNotificationEnvelope('EVT-COM-09-08', {
      merchantId: m1.id,
      sourceId: `ret-null-${suffix}`,
      warehouseId: whA,
    });
    (envReturnNull.payload as any).digest_window = null;
    await processor.processEnvelope(
      envReturnNull,
      'corr-ret-1',
      new Date('2026-11-28T16:55:00Z'),
      'outbox-ret-null-1'
    );
    await processor.processEnvelope(
      envReturnNull,
      'corr-ret-2',
      new Date('2026-11-28T17:05:00Z'),
      'outbox-ret-null-1'
    );
    const retNullRows = await prisma.notification.findMany({
      where: {
        merchant_id: m1.id,
        recipient_user_id: whUserA.id,
        event_type: 'EVT-COM-09-08',
        source_id: `ret-null-${suffix}`,
      },
    });
    assert.equal(
      retNullRows.length,
      1,
      'Cross-midnight replay with null digest_window must not duplicate'
    );
    assert.equal(retNullRows[0].digest_count, 1);
  }));

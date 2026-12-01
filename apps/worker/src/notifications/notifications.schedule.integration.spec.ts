import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { NotificationStatusEnum, RoleEnum } from '@prisma/client';
import { AppConfig, resolveNotificationDeliveryConfig } from '@shipde/config';
import { evaluateRecipientSchedule } from '@shipde/contracts';
import { buildFixtureNotificationEnvelope } from '@shipde/testkit';
import { createDigestRecipient, withWorkerFixture } from './notifications.integration-support.spec';

/**
 * FEAT-COM-09 schedules and resolution (TEST-COM-09-11) on a fake clock.
 */
// TEST-COM-09-11: a fake clock drives the governed schedule, as the future D1 producers will.
// Fixture producer evidence only: nothing in this feature emits these events live.
const scheduleAt = (config: AppConfig, timezone: string, now: string, eventAgeHours?: number) =>
  evaluateRecipientSchedule({
    ...resolveNotificationDeliveryConfig(config),
    timezone,
    now: new Date(now),
    eventAgeHours,
  });

test('TEST-COM-09-11: the digest hour follows the recipient timezone, with one notice per day', () =>
  withWorkerFixture(async (fx) => {
    const { config, suffix, processor, createMerchant } = fx;
    const m2 = await createMerchant('M2');
    const { acctM2, digestGroupRow } = await createDigestRecipient(fx, m2.id);
    // Digest hour 8 in the recipient's timezone (UTC+7 here): 00:59Z is 07:59 local, 01:00Z is 08:00.
    let clockRevision = 10;
    for (const day of ['2026-12-10', '2026-12-11']) {
      assert.equal(scheduleAt(config, acctM2.timezone, `${day}T00:59:00Z`).digestDue, false);
      const due = scheduleAt(config, acctM2.timezone, `${day}T01:00:00Z`);
      assert.deepEqual([due.digestDue, due.localDate], [true, day]);
      clockRevision += 1;
      const envelope = buildFixtureNotificationEnvelope('EVT-COM-09-10', {
        merchantId: m2.id,
        digestWindow: due.localDate,
        queueRevision: clockRevision,
      });
      const outboxId = `outbox-clock-${due.localDate}-${suffix}`;
      await processor.processEnvelope(envelope, 'corr-clock', new Date(), outboxId);
      await processor.processEnvelope(envelope, 'corr-clock-replay', new Date(), outboxId);
    }
    for (const day of ['2026-12-10', '2026-12-11']) {
      assert.deepEqual(
        (await digestGroupRow(day)).map((row) => row.digest_count),
        [1],
        `${day} must have its own digest notice, counted once`
      );
    }
  }));

test('TEST-COM-09-11: each overdue tier adds one notice, and a resolution closes only its tier', () =>
  withWorkerFixture(async ({ prisma, config, suffix, processor, createMerchant, createUser }) => {
    const m1 = await createMerchant('M1');
    const whA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const whUserA = await createUser(m1.id, 'wha', {
      role: RoleEnum.WAREHOUSE,
      warehouse_scopes: [whA],
    });
    // Escalation tiers 4/12/24 hours: each boundary adds one notice, a replay adds none.
    const overdueShipment = `shp-tier-${suffix}`;
    const tierRows = () =>
      prisma.notification.findMany({
        where: {
          merchant_id: m1.id,
          recipient_user_id: whUserA.id,
          event_type: 'EVT-COM-09-06',
          source_id: overdueShipment,
        },
        orderBy: { group_key: 'asc' },
      });
    for (const [age, tier] of [
      [3.99, null],
      [4, 1],
      [11.99, 1],
      [12, 2],
    ] as const) {
      const due = scheduleAt(config, whUserA.timezone, '2026-12-10T01:00:00Z', age);
      assert.equal(due.escalationTier, tier, `${age} hours`);
      if (due.escalationTier === null) continue;
      const envelope = buildFixtureNotificationEnvelope('EVT-COM-09-06', {
        merchantId: m1.id,
        sourceId: overdueShipment,
        warehouseId: whA,
      });
      (envelope.payload as any).overdue_tier = due.escalationTier;
      await processor.processEnvelope(envelope, `corr-tier-${age}`);
    }
    assert.deepEqual(
      (await tierRows()).map((row) => row.group_key),
      [`${overdueShipment}:1`, `${overdueShipment}:2`]
    );
    // Reading resolves nothing; a resolution closes only the tier it targets.
    await prisma.notification.updateMany({
      where: { merchant_id: m1.id, source_id: overdueShipment },
      data: { read_at: new Date() },
    });
    await processor.processEnvelope(
      {
        ...buildFixtureNotificationEnvelope('EVT-COM-09-06', {
          merchantId: m1.id,
          sourceId: overdueShipment,
          warehouseId: whA,
        }),
        is_resolution: true,
        target_group_key: `${overdueShipment}:1`,
        resolution_id: `res-${overdueShipment}`,
        payload: {},
      },
      'corr-tier-resolve'
    );
    assert.deepEqual(
      (await tierRows()).map((row) => row.status),
      [NotificationStatusEnum.RESOLVED, NotificationStatusEnum.ACTIVE]
    );
  }));

test('TEST-COM-09-11: a resolution event resolves its matching notice', () =>
  withWorkerFixture(async ({ prisma, processor, createMerchant, createOwner }) => {
    const m2 = await createMerchant('M2');
    await createOwner(m2.id);
    const ca1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    await processor.processEnvelope(
      buildFixtureNotificationEnvelope('EVT-COM-09-02', {
        merchantId: m2.id,
        sourceId: ca1,
        carrierAccountId: ca1,
        incidentId: 'inc-fail-2',
      }),
      'corr-w5-seed'
    );
    // 5. TEST-COM-09-11: Resolution envelope marks matching active notice RESOLVED idempotently
    const resolveRes = await processor.processEnvelope(
      {
        schema_version: 1,
        event: 'EVT-COM-09-02',
        occurred_at: new Date().toISOString(),
        merchant_id: m2.id,
        is_resolution: true,
        target_group_key: `${ca1}:expiring:inc-fail-2`,
        resolution_id: 'res-inc-fail-2',
        source: {
          type: 'carrier_account',
          id: ca1,
          branch_id: null,
          warehouse_id: null,
          carrier_account_id: ca1,
        },
        payload: {},
      },
      'corr-w5'
    );
    assert.equal(resolveRes.status, 'RESOLVED');
    assert.equal(resolveRes.resolvedCount, 1);
    const resolvedNotice = await prisma.notification.findFirst({
      where: { merchant_id: m2.id, group_key: `${ca1}:expiring:inc-fail-2` },
    });
    assert.equal(resolvedNotice?.status, NotificationStatusEnum.RESOLVED);
  }));

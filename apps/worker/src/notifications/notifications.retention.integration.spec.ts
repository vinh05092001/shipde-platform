import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { NotificationStatusEnum, RoleEnum } from '@prisma/client';
import { NOTIFICATION_MATRIX_RULES, NotificationEventType } from '@shipde/contracts';
import { buildFixtureNotificationEnvelope } from '@shipde/testkit';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationProcessor } from './notification.processor';
import { withWorkerFixture } from './notifications.integration-support.spec';

/**
 * FEAT-COM-09 retention (TEST-COM-09-16): tenant scope, audit rollback and the rule for each event.
 */
test('TEST-COM-09-16: a purge stays in its tenant, keeps audit entries and rolls back with its audit', () =>
  withWorkerFixture(
    async ({ prisma, config, controlledTransport, processor, createMerchant, createOwner }) => {
      const m1 = await createMerchant('M1');
      const m2 = await createMerchant('M2');
      for (const merchant of [m1, m2]) {
        await createOwner(merchant.id);
        await processor.processEnvelope(
          buildFixtureNotificationEnvelope('EVT-COM-09-05', {
            merchantId: merchant.id,
            sourceId: 'shp-u1',
          }),
          'corr-w6-seed'
        );
      }
      // 6. TEST-COM-09-16: Tenant-scoped retention purge deletes m1 expired rows without touching m2 or AuditLog
      const futureClock = new Date(Date.now() + 60 * 86400 * 1000);
      await prisma.notification.updateMany({
        where: { merchant_id: m1.id },
        data: { status: NotificationStatusEnum.RESOLVED, resolved_at: new Date() },
      });
      const m1Before = await prisma.notification.count({ where: { merchant_id: m1.id } });
      const auditFailure = prisma.$extends({
        query: {
          auditLog: {
            create: async () => {
              throw new Error('Simulated audit write failure');
            },
          },
        },
      });
      await assert.rejects(
        new NotificationProcessor(
          auditFailure as unknown as PrismaService,
          config,
          controlledTransport
        ).purgeExpiredForTenant(m1.id, futureClock, 'corr-w6-audit-failure'),
        /Simulated audit write failure/
      );
      assert.equal(
        await prisma.notification.count({ where: { merchant_id: m1.id } }),
        m1Before,
        'A purge whose audit write fails must not delete anything'
      );
      const purgeRes = await processor.purgeExpiredForTenant(m1.id, futureClock, 'corr-w6');
      assert.ok(purgeRes.deletedCount >= 1);
      const m2Remaining = await prisma.notification.count({ where: { merchant_id: m2.id } });
      assert.ok(m2Remaining >= 1, 'Purging m1 must not touch m2 notifications');
      const m1AuditCount = await prisma.auditLog.count({ where: { merchant_id: m1.id } });
      assert.ok(m1AuditCount >= 1, 'Retention purge must preserve immutable AuditLog');
      assert.equal(
        await prisma.auditLog.count({
          where: { merchant_id: m1.id, action: 'NOTIFICATION_RETENTION_PURGED' },
        }),
        1,
        'Only the committed purge is audited'
      );
    }
  ));

test('TEST-COM-09-16: each event category follows its approved rule on a fixed clock', () =>
  withWorkerFixture(async ({ prisma, suffix, processor, createMerchant, createOwner }) => {
    const m2 = await createMerchant('M2');
    const ownerM2 = await createOwner(m2.id);
    const m3 = await createMerchant('M3');
    // 6b. TEST-COM-09-16: the approved rule for each event category, on a fixed clock
    for (const role of [
      RoleEnum.OWNER,
      RoleEnum.OPS_CSKH,
      RoleEnum.WAREHOUSE,
      RoleEnum.ACCOUNTANT,
    ]) {
      // No verified email, so every email ends SKIPPED_NO_VERIFIED_EMAIL and holds nothing back.
      await prisma.user.create({
        data: {
          merchant_id: m3.id,
          email: `ret.${role.toLowerCase()}.${suffix}@shipde.vn`,
          full_name: `Retention ${role}`,
          password_hash: 'hash',
          role,
          status: 'active',
          store_scopes: ['*'],
          warehouse_scopes: ['*'],
          carrier_account_scopes: ['*'],
        },
      });
    }
    const createdAt = new Date('2026-01-01T00:00:00Z');
    const expiresAt = new Date(createdAt.getTime() + 30 * 86_400_000);
    const purgeM3 = async (asOf = expiresAt) =>
      (await processor.purgeExpiredForTenant(m3.id, asOf, 'corr-w6b')).deletedCount;
    const storeM3 = async (
      event: NotificationEventType,
      sourceId: string,
      change: Record<string, unknown> = {}
    ) => {
      const envelope = buildFixtureNotificationEnvelope(event, { merchantId: m3.id, sourceId });
      Object.assign(envelope.payload, change);
      const result = await processor.processEnvelope(envelope, 'corr-w6b', createdAt, sourceId);
      assert.equal(result.status, 'PROCESSED', `${event}: ${result.error}`);
    };
    for (const event of Object.keys(NOTIFICATION_MATRIX_RULES) as NotificationEventType[]) {
      await storeM3(event, `ret-${event}`);
    }
    await storeM3('EVT-COM-09-08', 'ret-overdue', { condition: 'overdue', overdue_tier: 1 });
    const keptM3 = async () =>
      (
        await prisma.notification.findMany({
          where: { merchant_id: m3.id },
          distinct: ['source_id'],
          orderBy: { source_id: 'asc' },
        })
      ).map((row) => row.source_id);
    assert.equal((await keptM3()).length, 15, 'Every event must have stored a notice');
    // A neighbouring tenant's deletable row, and one written without the new column's value.
    const [template] = await prisma.notification.findMany({
      where: { merchant_id: m3.id, event_type: 'EVT-COM-09-03' },
      take: 1,
    });
    const { id: _templateId, ...templateData } = template;
    const neighbour = await prisma.notification.create({
      data: { ...templateData, merchant_id: m2.id, recipient_user_id: ownerM2.id },
    });
    const { retain_until_resolved: _omitted, ...withoutRule } = templateData;
    await prisma.notification.create({
      data: { ...withoutRule, source_id: 'ret-no-rule', group_key: 'ret-no-rule' },
    });

    assert.equal(await purgeM3(new Date(expiresAt.getTime() - 1)), 0, 'Nothing has expired yet');
    assert.ok((await purgeM3()) > 0);
    assert.deepEqual(
      await keptM3(),
      [
        ...['02', '04', '05', '06', '07', '12', '14'].map((n) => `ret-EVT-COM-09-${n}`),
        'ret-no-rule',
        'ret-overdue',
      ].sort()
    );
    const unresolved = await prisma.notification.findMany({
      where: { merchant_id: m3.id, source_id: { not: 'ret-no-rule' } },
      distinct: ['event_type', 'group_key'],
    });
    for (const row of unresolved) {
      await processor.processEnvelope(
        {
          ...buildFixtureNotificationEnvelope(row.event_type as NotificationEventType, {
            merchantId: m3.id,
            sourceId: row.source_id,
          }),
          is_resolution: true,
          target_group_key: row.group_key,
          resolution_id: `res-${row.id}`,
          payload: {},
        },
        'corr-w6b-resolve'
      );
    }
    assert.ok((await purgeM3()) > 0);
    assert.deepEqual(await keptM3(), ['ret-no-rule'], 'Expired and resolved notices are deleted');
    await prisma.notification.deleteMany({ where: { merchant_id: m3.id } });
    assert.equal(await prisma.notification.count({ where: { id: neighbour.id } }), 1);
    await prisma.notification.deleteMany({ where: { id: neighbour.id } });
  }));

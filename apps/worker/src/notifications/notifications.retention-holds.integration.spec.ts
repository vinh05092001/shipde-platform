import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  NotificationChannelEnum,
  NotificationDeliveryStateEnum,
  Prisma,
  RoleEnum,
} from '@prisma/client';
import { NotificationEventType } from '@shipde/contracts';
import { buildFixtureNotificationEnvelope } from '@shipde/testkit';
import { NotificationProcessor } from './notification.processor';
import { WorkerFixture, withWorkerFixture } from './notifications.integration-support.spec';

/**
 * FEAT-COM-09 retention (TEST-COM-09-16): unfinished email keeps its notice, including during a purge.
 */
/** A tenant with one expired, deletable notice as a template, and a neighbour's copy of it. */
async function expiredNotices({
  prisma,
  processor,
  createMerchant,
  createOwner,
  createUser,
}: WorkerFixture) {
  const m2 = await createMerchant('M2');
  const ownerM2 = await createOwner(m2.id);
  const m3 = await createMerchant('M3');
  // No verified email, so nothing but the rows each test adds can hold a notice back.
  await createUser(m3.id, 'ret.ops', {
    role: RoleEnum.OPS_CSKH,
    email_verified_at: null,
    store_scopes: ['*'],
    warehouse_scopes: ['*'],
    carrier_account_scopes: ['*'],
  });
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
  await storeM3('EVT-COM-09-03', 'ret-EVT-COM-09-03');
  const [template] = await prisma.notification.findMany({
    where: { merchant_id: m3.id, event_type: 'EVT-COM-09-03' },
    take: 1,
  });
  const { id: _templateId, ...templateData } = template;
  const neighbour = await prisma.notification.create({
    data: { ...templateData, merchant_id: m2.id, recipient_user_id: ownerM2.id },
  });

  await prisma.notification.deleteMany({ where: { merchant_id: m3.id } });
  return { m3, expiresAt, purgeM3, templateData, neighbour };
}

test('TEST-COM-09-16: an email that still needs work keeps its notice', () =>
  withWorkerFixture(async (fx) => {
    const { prisma } = fx;
    const { purgeM3, templateData } = await expiredNotices(fx);
    // An email that still needs work keeps its notice, whatever the category.
    for (const [state, kept] of [
      [NotificationDeliveryStateEnum.PENDING, true],
      [NotificationDeliveryStateEnum.IN_FLIGHT, true],
      [NotificationDeliveryStateEnum.FAILED, true],
      [NotificationDeliveryStateEnum.UNKNOWN, true],
      [NotificationDeliveryStateEnum.DEAD_LETTER, true],
      [NotificationDeliveryStateEnum.SENT, false],
      [NotificationDeliveryStateEnum.NOT_CONFIGURED, false],
      [NotificationDeliveryStateEnum.SKIPPED_NO_VERIFIED_EMAIL, false],
    ] as const) {
      const held = await prisma.notification.create({ data: templateData });
      await prisma.notificationChannelDelivery.create({
        data: {
          notification_id: held.id,
          channel: NotificationChannelEnum.EMAIL,
          state,
          correlation_id: 'corr-w6b-email',
        },
      });
      assert.equal(await purgeM3(), kept ? 0 : 1, `Email in ${state}`);
      await prisma.notification.deleteMany({ where: { id: held.id } });
    }
  }));

test('TEST-COM-09-16: a purge sees an email that is being added', () =>
  withWorkerFixture(async (fx) => {
    const { prisma } = fx;
    const { purgeM3, templateData, neighbour } = await expiredNotices(fx);
    // An email row being added while the purge runs must keep its notice too.
    const raced = await prisma.notification.create({ data: templateData });
    let purgeDuringInsert: Promise<number> = Promise.resolve(-1);
    await prisma.$transaction(async (tx) => {
      await tx.notificationChannelDelivery.create({
        data: {
          notification_id: raced.id,
          channel: NotificationChannelEnum.EMAIL,
          state: NotificationDeliveryStateEnum.PENDING,
          correlation_id: 'corr-w6b-race',
        },
      });
      purgeDuringInsert = purgeM3();
      await new Promise((r) => setTimeout(r, 1000));
    });
    assert.equal(await purgeDuringInsert, 0, 'The purge must see the email that was being added');
    assert.equal(await prisma.notification.count({ where: { id: raced.id } }), 1);
    assert.equal(await prisma.notification.count({ where: { id: neighbour.id } }), 1);
  }));

test('TEST-COM-09-16: a purge cannot delete a notice committed after it took its locks', () =>
  withWorkerFixture(async (fx) => {
    const { prisma, config } = fx;
    const { m3, expiresAt, purgeM3, templateData, neighbour } = await expiredNotices(fx);
    // One deletable notice that the purge does lock, so the delete has something to remove.
    const locked = await prisma.notification.create({
      data: { ...templateData, source_id: 'ret-locked', group_key: 'ret-locked' },
    });
    // So must a notice committed after the purge took its locks, with its email still uncommitted.
    let late = locked;
    let lateEmail: Promise<unknown> = Promise.resolve();
    const purgePausedAfterLock = new NotificationProcessor(
      {
        $transaction: (run: (tx: unknown) => Promise<unknown>) =>
          prisma.$transaction((tx) =>
            run(
              new Proxy(tx, {
                get: (target, key) =>
                  key !== 'notification'
                    ? Reflect.get(target, key)
                    : {
                        deleteMany: async (args: Prisma.NotificationDeleteManyArgs) => {
                          late = await prisma.notification.create({
                            data: { ...templateData, source_id: 'ret-late', group_key: 'ret-late' },
                          });
                          await new Promise<void>((emailAdded) => {
                            lateEmail = prisma.$transaction(async (emailTx) => {
                              await emailTx.notificationChannelDelivery.create({
                                data: {
                                  notification_id: late.id,
                                  channel: NotificationChannelEnum.EMAIL,
                                  state: NotificationDeliveryStateEnum.PENDING,
                                  correlation_id: 'corr-w6b-late',
                                },
                              });
                              emailAdded();
                              await new Promise((r) => setTimeout(r, 1000));
                            });
                          });
                          return target.notification.deleteMany(args);
                        },
                      },
              })
            )
          ),
      } as any,
      config
    );
    const pausedPurge = await purgePausedAfterLock.purgeExpiredForTenant(
      m3.id,
      expiresAt,
      'corr-w6b-late'
    );
    await lateEmail;
    assert.equal(await prisma.notification.count({ where: { id: late.id } }), 1, 'Late notice');
    assert.equal(pausedPurge.deletedCount, 1, 'Only the locked notice may be deleted');
    assert.equal(await prisma.notification.count({ where: { id: locked.id } }), 0);
    assert.equal(await purgeM3(), 0, 'A later purge sees the committed email');
    await prisma.notification.deleteMany({
      where: { id: { in: [neighbour.id, late.id] } },
    });
  }));

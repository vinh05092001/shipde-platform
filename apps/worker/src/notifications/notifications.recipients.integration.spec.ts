import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { NotificationChannelEnum, NotificationDeliveryStateEnum, RoleEnum } from '@prisma/client';
import { buildFixtureNotificationEnvelope } from '@shipde/testkit';
import { withWorkerFixture } from './notifications.integration-support.spec';

/**
 * FEAT-COM-09 recipients: protected events (TEST-COM-09-02), scopes and custom roles (TEST-COM-09-08).
 */
test('TEST-COM-09-02: a protected event overrides channels and records a missing verified email', () =>
  withWorkerFixture(async ({ prisma, suffix, processor, createMerchant }) => {
    const m1 = await createMerchant('M1');
    const whA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const br1 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    // Owner with both channels=false (legacy row) AND unverified email -> D3 must still deliver in-app + SKIPPED_NO_VERIFIED_EMAIL
    const ownerLegacy = await prisma.user.create({
      data: {
        merchant_id: m1.id,
        email: `legacy.${suffix}@shipde.vn`,
        email_verified_at: null,
        full_name: 'Legacy Owner',
        password_hash: 'hash',
        role: RoleEnum.OWNER,
        status: 'active',
        store_scopes: ['*'],
        warehouse_scopes: ['*'],
        carrier_account_scopes: ['*'],
        notification_preferences: {
          channels: { in_app: false, email: false, push: false },
          subscriptions: {
            security_alerts: true,
            create_unknown: true,
            claim_deadline_warning: true,
          },
        },
      },
    });
    // 1. TEST-COM-09-02: Protected EVT-COM-09-05 overrides channels.in_app=false & records SKIPPED_NO_VERIFIED_EMAIL
    const envCreateUnknown = buildFixtureNotificationEnvelope('EVT-COM-09-05', {
      merchantId: m1.id,
      sourceId: 'shp-u1',
      branchId: br1,
      warehouseId: whA,
    });
    const res1 = await processor.processEnvelope(envCreateUnknown, 'corr-w1');
    assert.equal(res1.status, 'PROCESSED');
    const nLegacy = await prisma.notification.findFirst({
      where: { merchant_id: m1.id, recipient_user_id: ownerLegacy.id, event_type: 'EVT-COM-09-05' },
      include: { deliveries: true },
    });
    assert.ok(nLegacy, 'Protected event must deliver in-app even when channels.in_app=false');
    const emailDel = nLegacy.deliveries.find((d) => d.channel === NotificationChannelEnum.EMAIL);
    assert.equal(emailDel?.state, NotificationDeliveryStateEnum.SKIPPED_NO_VERIFIED_EMAIL);
  }));

test('TEST-COM-09-08: pickup notices follow warehouse scope and custom-role capability', () =>
  withWorkerFixture(async ({ prisma, suffix, processor, createMerchant, afterMerchants }) => {
    const m1 = await createMerchant('M1');
    const whA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const whB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    // Two WAREHOUSE users with different warehouse_scopes (TEST-COM-09-08)
    const whUserA = await prisma.user.create({
      data: {
        merchant_id: m1.id,
        email: `wha.${suffix}@shipde.vn`,
        email_verified_at: new Date(),
        full_name: 'Warehouse A',
        password_hash: 'hash',
        role: RoleEnum.WAREHOUSE,
        status: 'active',
        warehouse_scopes: [whA],
      },
    });
    const whUserB = await prisma.user.create({
      data: {
        merchant_id: m1.id,
        email: `whb.${suffix}@shipde.vn`,
        email_verified_at: new Date(),
        full_name: 'Warehouse B',
        password_hash: 'hash',
        role: RoleEnum.WAREHOUSE,
        status: 'active',
        warehouse_scopes: [whB],
      },
    });
    // Two custom roles in warehouse A's scope: only one holds the EVT-COM-09-06 capability (TEST-COM-09-08).
    // The base role is ACCOUNTANT, which EVT-COM-09-06 never addresses, so only the capability can match.
    let pickupManage = await prisma.permission.findUnique({ where: { code: 'pickup.manage' } });
    if (!pickupManage) {
      pickupManage = await prisma.permission.create({
        data: { code: 'pickup.manage', name: 'Pickup manage', category: 'pickup' },
      });
      const permissionId = pickupManage.id;
      afterMerchants(() => prisma.permission.delete({ where: { id: permissionId } }));
    }
    const makeCustomRoleUser = async (name: string, permissionIds: string[]) => {
      const role = await prisma.role.create({
        data: {
          merchant_id: m1.id,
          name,
          name_lower: name.toLowerCase(),
          permissions: { create: permissionIds.map((permission_id) => ({ permission_id })) },
        },
      });
      return prisma.user.create({
        data: {
          merchant_id: m1.id,
          email: `${name.toLowerCase().replace(/ /g, '-')}.${suffix}@example.invalid`,
          full_name: name,
          password_hash: 'hash',
          role: RoleEnum.ACCOUNTANT,
          custom_role_id: role.id,
          status: 'active',
          warehouse_scopes: [whA],
        },
      });
    };
    const customWithCapability = await makeCustomRoleUser('Pickup custom', [pickupManage.id]);
    const customWithoutCapability = await makeCustomRoleUser('Plain custom', []);
    // 2. TEST-COM-09-08: Warehouse A gets EVT-COM-09-06 for whA, Warehouse B gets 0
    const envPickup = buildFixtureNotificationEnvelope('EVT-COM-09-06', {
      merchantId: m1.id,
      sourceId: 'shp-p1',
      warehouseId: whA,
    });
    await processor.processEnvelope(envPickup, 'corr-w2');
    for (const [user, expected] of [
      [customWithCapability, 1],
      [customWithoutCapability, 0],
    ] as const) {
      assert.equal(
        await prisma.notification.count({
          where: { merchant_id: m1.id, recipient_user_id: user.id, event_type: 'EVT-COM-09-06' },
        }),
        expected,
        `${user.full_name} must have ${expected} pickup notices`
      );
    }
    const countA = await prisma.notification.count({
      where: { merchant_id: m1.id, recipient_user_id: whUserA.id, event_type: 'EVT-COM-09-06' },
    });
    const countB = await prisma.notification.count({
      where: { merchant_id: m1.id, recipient_user_id: whUserB.id, event_type: 'EVT-COM-09-06' },
    });
    assert.equal(countA, 1);
    assert.equal(countB, 0);
  }));

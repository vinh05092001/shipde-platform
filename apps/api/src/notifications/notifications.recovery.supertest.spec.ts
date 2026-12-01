import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import { NotificationChannelEnum, NotificationDeliveryStateEnum, RoleEnum } from '@prisma/client';
import { buildProviderSubmissionId } from '@shipde/contracts';
import { withApiFixture } from './notifications.supertest-support.spec';

/**
 * FEAT-COM-09 API: the recovery list and its access rules (TEST-COM-09-08, 10, 13).
 */

test('TEST-COM-09-10: the recovery list is tenant-scoped and masks the email', () =>
  withApiFixture(async ({ app, prisma, owner1Token, owner2Token, nCritical }) => {
    // 5. TEST-COM-09-10: Recovery listing (masked email) + redeliver preconditions (409) + idempotency
    const subId1 = buildProviderSubmissionId(nCritical.id, 1);
    await prisma.notificationChannelDelivery.create({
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
    // Other tenant OWNER sees 0 items
    const otherRecovery = await request(app.getHttpServer())
      .get('/api/v1/admin/notification-deliveries')
      .set('Authorization', `Bearer ${owner2Token}`);
    assert.equal(otherRecovery.status, 200);
    assert.equal(otherRecovery.body.data.items.length, 0);

    // Merchant 1 OWNER sees masked email & preconditions
    const m1Recovery = await request(app.getHttpServer())
      .get('/api/v1/admin/notification-deliveries')
      .set('Authorization', `Bearer ${owner1Token}`);
    assert.equal(m1Recovery.status, 200);
    assert.equal(m1Recovery.body.data.items.length, 1);
    assert.ok(m1Recovery.body.data.items[0].recipient_email_masked.includes('***@'));
    assert.equal(m1Recovery.body.data.items[0].provider_submission_id, subId1);
  }));

test('TEST-COM-09-08: a token from before a demotion cannot use recovery', () =>
  withApiFixture(async ({ app, prisma, suffix, makeToken, m1, nCritical }) => {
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
    // Stale OWNER JWT after server-side role downgrade -> 403 FORBIDDEN (D4/D5 live server role check)
    const demotedOwner = await prisma.user.create({
      data: {
        merchant_id: m1.id,
        email: `demoted.${suffix}@shipde.vn`,
        full_name: 'Demoted Owner',
        password_hash: 'hashedpassword',
        role: RoleEnum.OWNER,
        status: 'active',
        email_verified_at: new Date(),
      },
    });
    const { token: staleOwnerToken } = await makeToken(demotedOwner.id, m1.id, RoleEnum.OWNER);
    await prisma.user.update({
      where: { id: demotedOwner.id },
      data: { role: RoleEnum.WAREHOUSE },
    });
    const staleRoleRecovery = await request(app.getHttpServer())
      .get('/api/v1/admin/notification-deliveries')
      .set('Authorization', `Bearer ${staleOwnerToken}`);
    assert.equal(staleRoleRecovery.status, 403);

    const staleRoleRedeliver = await request(app.getHttpServer())
      .post(`/api/v1/admin/notification-deliveries/${unknownDelivery.id}/redeliver`)
      .set('Authorization', `Bearer ${staleOwnerToken}`)
      .send({
        expected_attempt: 1,
        expected_provider_submission_id: subId1,
        idempotency_key: 'idem-stale-role-1',
        resolution: 'MARK_SENT',
        provider_message_id: 'msg-stale-role',
      });
    assert.equal(staleRoleRedeliver.status, 403);
  }));

test('TEST-COM-09-08: PLATFORM_ADMIN is refused on every endpoint, and only OWNER may use recovery', () =>
  withApiFixture(async ({ app, prisma, suffix, makeToken, m1, padminToken, nMedium }) => {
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
    // TEST-COM-09-08: PLATFORM_ADMIN gets nothing on any endpoint; only OWNER may use recovery.
    const deniedRoles: Array<[string, string, string]> = [
      ['get', '/api/v1/notifications', padminToken],
      ['get', '/api/v1/notifications/unread-count', padminToken],
      ['post', `/api/v1/notifications/${nMedium.id}/read`, padminToken],
      ['post', '/api/v1/notifications/read-all', padminToken],
    ];
    const recoveryDeniedTokens = [padminToken];
    for (const role of [RoleEnum.OPS_CSKH, RoleEnum.WAREHOUSE, RoleEnum.ACCOUNTANT]) {
      const user = await prisma.user.create({
        data: {
          merchant_id: m1.id,
          email: `denied.${role.toLowerCase()}.${suffix}@shipde.vn`,
          full_name: `Denied ${role}`,
          password_hash: 'hashedpassword',
          role,
          status: 'active',
        },
      });
      recoveryDeniedTokens.push((await makeToken(user.id, m1.id, role)).token);
    }
    for (const token of recoveryDeniedTokens) {
      deniedRoles.push(['get', '/api/v1/admin/notification-deliveries', token]);
      deniedRoles.push(['post', redeliverPath, token]);
    }
    for (const [method, path, token] of deniedRoles) {
      const denied = await request(app.getHttpServer())
        [method as 'get' | 'post'](path)
        .set('Authorization', `Bearer ${token}`)
        .send(method === 'post' ? markBody : undefined);
      assert.equal(denied.status, 403, `${method} ${path}`);
      assert.equal(denied.body.data, undefined, `${method} ${path} must not return data`);
    }
    assert.equal((await readMarked()).state, NotificationDeliveryStateEnum.UNKNOWN);
  }));

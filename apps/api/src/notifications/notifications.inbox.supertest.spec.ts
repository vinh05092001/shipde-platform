import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomInt } from 'node:crypto';
import request from 'supertest';
import { RoleEnum } from '@prisma/client';
import { NOTIFICATION_EVENT } from '@shipde/contracts';
import { withApiFixture } from './notifications.supertest-support.spec';

/**
 * FEAT-COM-09 API: list, unread count, reading and isolation (TEST-COM-09-02, 06, 08), plus the protected
 * preference audit (02, 13) and the invitation outbox row (01).
 */

test('TEST-COM-09-02: a recipient gets their notices by severity, and the unread count', () =>
  withApiFixture(async ({ app, owner1Token, nCritical, nMedium }) => {
    // Prove real auth /api/v1/me = 200
    const meRes = await request(app.getHttpServer())
      .get('/api/v1/me')
      .set('Authorization', `Bearer ${owner1Token}`);
    assert.equal(meRes.status, 200);
    // 1. TEST-COM-09-02: GET /api/v1/notifications returns 200 ordered by severity_rank desc
    const listRes = await request(app.getHttpServer())
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${owner1Token}`);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.data.items.length, 2);
    assert.equal(listRes.body.data.items[0].id, nCritical.id);
    assert.equal(listRes.body.data.items[1].id, nMedium.id);

    // Unread count
    const countRes = await request(app.getHttpServer())
      .get('/api/v1/notifications/unread-count')
      .set('Authorization', `Bearer ${owner1Token}`);
    assert.equal(countRes.status, 200);
    assert.equal(countRes.body.data.unread_count, 2);
  }));

test('TEST-COM-09-08: other tenants, other recipients and PLATFORM_ADMIN are refused', () =>
  withApiFixture(async ({ app, owner1Token, ops1Token, padminToken, nCritical, nOtherTenant }) => {
    // 2. TEST-COM-09-08: Tenant/recipient isolation + PLATFORM_ADMIN 403
    const crossRead = await request(app.getHttpServer())
      .post(`/api/v1/notifications/${nOtherTenant.id}/read`)
      .set('Authorization', `Bearer ${owner1Token}`);
    assert.equal(crossRead.status, 404); // identical 404 anti-enumeration

    const otherRecipientRead = await request(app.getHttpServer())
      .post(`/api/v1/notifications/${nCritical.id}/read`)
      .set('Authorization', `Bearer ${ops1Token}`);
    assert.equal(otherRecipientRead.status, 404);

    const padminList = await request(app.getHttpServer())
      .get('/api/v1/notifications')
      .set('Authorization', `Bearer ${padminToken}`);
    assert.equal(padminList.status, 403);
  }));

test('TEST-COM-09-06: reading twice at once is idempotent and resolves nothing', () =>
  withApiFixture(async ({ app, owner1Token, nCritical }) => {
    // 3. TEST-COM-09-06: Concurrent idempotent read mutations preserve ACTIVE status
    const [r1, r2] = await Promise.all([
      request(app.getHttpServer())
        .post(`/api/v1/notifications/${nCritical.id}/read`)
        .set('Authorization', `Bearer ${owner1Token}`),
      request(app.getHttpServer())
        .post(`/api/v1/notifications/${nCritical.id}/read`)
        .set('Authorization', `Bearer ${owner1Token}`),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(r1.body.data.status, 'ACTIVE'); // reading never resolves incident

    const countAfterRead = await request(app.getHttpServer())
      .get('/api/v1/notifications/unread-count')
      .set('Authorization', `Bearer ${owner1Token}`);
    assert.equal(countAfterRead.body.data.unread_count, 1);
  }));

test('TEST-COM-09-13: a rejected protected preference change is audited', () =>
  withApiFixture(async ({ app, prisma, m1, owner1, owner1Token }) => {
    // 6. TEST-COM-09-02 & 13: D3 protected preference rejection audited
    const rejectPrefRes = await request(app.getHttpServer())
      .patch('/api/v1/me/preferences')
      .set('Authorization', `Bearer ${owner1Token}`)
      .send({
        notification_preferences: {
          subscriptions: { security_alerts: false },
        },
      });
    assert.equal(rejectPrefRes.status, 400);
    const prefAudit = await prisma.auditLog.findFirst({
      where: {
        merchant_id: m1.id,
        user_id: owner1.id,
        action: 'PROTECTED_PREFERENCE_WRITE_REJECTED',
      },
    });
    assert.ok(prefAudit, 'Expected immutable AuditLog entry for protected preference rejection');
  }));

test('TEST-COM-09-01: sending an invitation writes its notification outbox row', () =>
  withApiFixture(async ({ app, prisma, suffix, owner1Token }) => {
    // 7. TEST-COM-09-01: Live D1 producer (invitation sent) atomically writes NOTIFICATION_EVENT outbox row
    const inviteRes = await request(app.getHttpServer())
      .post('/api/v1/invitations')
      .set('Authorization', `Bearer ${owner1Token}`)
      // The per-IP invitation limit is shared through Redis: do not inherit another run's count.
      .set('X-Forwarded-For', `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`)
      .send({
        email: `invited.${suffix}@shipde.vn`,
        role: RoleEnum.WAREHOUSE,
        store_scopes: [],
        warehouse_scopes: ['*'],
      });
    assert.equal(inviteRes.status, 201, JSON.stringify(inviteRes.body));
    const invitationId = inviteRes.body.data.id;
    const outboxRow = await prisma.outboxEvent.findFirst({
      where: {
        event_type: NOTIFICATION_EVENT,
        idempotency_key: { contains: invitationId },
      },
    });
    assert.ok(outboxRow, 'Expected atomic NOTIFICATION_EVENT outbox row for live invite_sent');
  }));

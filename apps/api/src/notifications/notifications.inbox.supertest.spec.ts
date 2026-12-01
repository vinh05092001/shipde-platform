import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomInt, randomUUID } from 'node:crypto';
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

test('TEST-COM-09-13: refused requests keep their correlation ID and leak nothing', async (t) => {
  const logs: string[] = [];
  for (const level of ['log', 'warn', 'error'] as const) {
    t.mock.method(
      console,
      level,
      (...args: unknown[]) => void logs.push(args.map(String).join(' '))
    );
  }
  await withApiFixture(async (fx) => {
    const { app, prisma, suffix, m1, owner1, owner1Token, ops1, ops1Token } = fx;
    const marker = `synthetic-private-${suffix}`;

    // D3/D4: a protected preference rejection is audited with safe fields only
    const prefCorrelation = `corr-pref-${suffix}`;
    const rejected = await request(app.getHttpServer())
      .patch('/api/v1/me/preferences')
      .set('Authorization', `Bearer ${owner1Token}`)
      .set('X-Correlation-ID', prefCorrelation)
      .send({ notification_preferences: { subscriptions: { security_alerts: false } } });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.headers['x-correlation-id'], prefCorrelation);
    const audits = await prisma.auditLog.findMany({
      where: {
        merchant_id: m1.id,
        user_id: owner1.id,
        action: 'PROTECTED_PREFERENCE_WRITE_REJECTED',
      },
    });
    assert.equal(audits.length, 1);
    assert.equal(audits[0].entity_id, owner1.id);
    assert.deepEqual(audits[0].new_value, {
      attempted_keys: ['security_alerts'],
      outcome: 'REJECTED',
      correlation_id: prefCorrelation,
    });

    // A failed authorization keeps the submitted values out of the error and the logs
    const deniedCorrelation = `corr-denied-${suffix}`;
    const denied = await request(app.getHttpServer())
      .post(`/api/v1/admin/notification-deliveries/${randomUUID()}/redeliver`)
      .set('Authorization', `Bearer ${ops1Token}`)
      .set('X-Correlation-ID', deniedCorrelation)
      .send({
        expected_attempt: 1,
        expected_provider_submission_id: marker,
        idempotency_key: marker,
        resolution: 'MARK_SENT',
        provider_message_id: marker,
      });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers['x-correlation-id'], deniedCorrelation);
    assert.equal(denied.body.error.code, 'FORBIDDEN');
    assert.equal(denied.body.data, undefined);

    const visible = JSON.stringify([rejected.body, denied.body, audits, logs]);
    for (const value of [marker, owner1.email, ops1.email, owner1Token, ops1Token]) {
      assert.ok(
        value && !visible.includes(value),
        'A private test value was returned, stored or logged'
      );
    }
  });
});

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

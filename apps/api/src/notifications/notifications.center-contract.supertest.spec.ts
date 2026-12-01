import 'reflect-metadata';
import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import request from 'supertest';
import { NotificationSeverityEnum, NotificationStatusEnum } from '@prisma/client';
import { withApiFixture } from './notifications.supertest-support.spec';

/**
 * FEAT-COM-09 API values the center screen needs: the event_type list filter (D2/D6) and
 * email_usable on GET /me (D3).
 */

const SECURITY = 'EVT-COM-09-01';

test('TEST-COM-09-12: event_type filters only the rows of the recipient, on every page', () =>
  withApiFixture(async (fx) => {
    const { app, prisma, m1, owner1, ops1, owner1Token, owner2Token, nOtherTenant } = fx;
    const seed = (recipientId: string, key: string, minutesAgo: number) =>
      prisma.notification.create({
        data: {
          merchant_id: m1.id,
          recipient_user_id: recipientId,
          event_type: SECURITY,
          severity: NotificationSeverityEnum.HIGH,
          severity_rank: 2,
          title: 'Security notice',
          body: 'Synthetic security notice',
          source_type: 'user',
          source_id: key,
          group_key: key,
          link_path: '/settings/notifications',
          status: NotificationStatusEnum.ACTIVE,
          retention_until: new Date(Date.now() + 86_400_000),
          created_at: new Date(Date.now() - minutesAgo * 60_000),
        },
      });
    const newer = await seed(owner1.id, 'sec-newer', 1);
    const older = await seed(owner1.id, 'sec-older', 2);
    await seed(ops1.id, 'sec-other-recipient', 1);

    const list = async (query: Record<string, string>, token = owner1Token) => {
      const res = await request(app.getHttpServer())
        .get('/api/v1/notifications')
        .query(query)
        .set('Authorization', `Bearer ${token}`);
      assert.equal(res.status, 200, JSON.stringify(res.body));
      return res.body.data as { items: { id: string }[]; next_cursor: string | null };
    };
    const ids = (page: { items: { id: string }[] }) => page.items.map((item) => item.id);

    assert.equal((await list({})).items.length, 4);
    assert.deepEqual(ids(await list({ event_type: SECURITY })), [newer.id, older.id]);
    assert.deepEqual(ids(await list({ event_type: 'EVT-COM-09-14' })), []);
    assert.deepEqual(ids(await list({ event_type: SECURITY }, owner2Token)), [nOtherTenant.id]);

    // The medium notice sorts last: if page two lost the filter, it would still have a next page.
    const first = await list({ event_type: SECURITY, limit: '1' });
    assert.deepEqual(ids(first), [newer.id]);
    assert.ok(first.next_cursor);
    const second = await list({ event_type: SECURITY, limit: '1', cursor: first.next_cursor });
    assert.deepEqual(ids(second), [older.id]);
    assert.equal(second.next_cursor, null);
  }));

test('TEST-COM-09-12: an unknown event_type is a validation error', () =>
  withApiFixture(async ({ app, owner1Token }) => {
    for (const query of [
      'event_type=EVT-COM-09-99',
      'event_type=toString',
      'event_type=',
      'event_type=EVT-COM-09-01&event_type=EVT-COM-09-02',
    ]) {
      const res = await request(app.getHttpServer())
        .get(`/api/v1/notifications?${query}`)
        .set('Authorization', `Bearer ${owner1Token}`);
      assert.equal(res.status, 400, query);
      assert.equal(res.body.error.code, 'VALIDATION_ERROR');
      assert.equal(res.body.error.fields?.[0]?.field, 'event_type', JSON.stringify(res.body));
    }
  }));

test('TEST-COM-09-02: GET /me says whether email can be used, without the verification time', () =>
  withApiFixture(async ({ app, prisma, owner1, owner1Token }) => {
    const cases = [
      { email: owner1.email, email_verified_at: new Date(), usable: true },
      { email: owner1.email, email_verified_at: null, usable: false },
      { email: null, email_verified_at: new Date(), usable: false },
      { email: null, email_verified_at: null, usable: false },
    ];
    for (const { usable, ...data } of cases) {
      await prisma.user.update({ where: { id: owner1.id }, data });
      const res = await request(app.getHttpServer())
        .get('/api/v1/me')
        .set('Authorization', `Bearer ${owner1Token}`);
      assert.equal(res.status, 200);
      assert.equal(res.body.data.email_usable, usable, JSON.stringify(data));
      assert.ok(!('email_verified_at' in res.body.data));
    }
  }));

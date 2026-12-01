import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { BranchActivityResponse } from '@shipde/contracts';
import request from 'supertest';
import {
  app,
  branch,
  branchEvents,
  db,
  denied,
  event,
  get,
  other,
  owner,
  platformEvent,
  session,
  shop,
  useActivitySuite,
} from './activity.supertest-support';

useActivitySuite();

test('AC-COM-07-01 deactivation commits the history returned by the guarded read', async () => {
  const { id } = await branch();
  const origin = randomUUID();
  const read = randomUUID();
  await request(app.getHttpServer())
    .post(`/api/v1/branches/${id.toUpperCase()}/deactivate`)
    .set('Authorization', `Bearer ${owner.token}`)
    .set('x-correlation-id', origin)
    .expect(200);
  const stored = await db.auditLog.findFirstOrThrow({
    where: { merchant_id: shop, action: 'BRANCH_DEACTIVATED', reason: `correlation_id:${origin}` },
  });
  const response = await get(id, owner.token, read).expect(200);
  const { data, meta }: BranchActivityResponse = response.body;
  assert.equal(meta.correlation_id, read);
  assert.equal(data.next_cursor, null);
  assert.equal(data.items.length, 1);
  const [item] = data.items;
  assert.match(item.occurred_at, /Z$/);
  assert.equal(Date.parse(item.occurred_at), stored.created_at.getTime());
  assert.deepEqual(item, {
    id: stored.id,
    occurred_at: item.occurred_at,
    actor_id: owner.id,
    action: 'BRANCH_DEACTIVATED',
    correlation_id: origin,
    before: { status: 'ACTIVE' },
    after: { status: 'INACTIVE' },
    change: 'recorded',
    protected_changes: false,
  });
});

test('AC-COM-07-02 requires an active session', async () => {
  const { id } = await branch();
  for (const [token, code] of [
    [null, 'UNAUTHENTICATED'],
    ['invalid', 'SESSION_INVALID'],
  ] as const) {
    denied((await get(id, token).expect(401)).body, code);
  }
});

test('AC-COM-07-03 rechecks both grants, branch scope and support authority on every page', async () => {
  const { id, code } = await branch();
  await event(id);
  await event(id);
  const grants = ['iam:shop_view', 'audit:view'];
  for (const user of [
    await session('OPS_CSKH'),
    await session('ACCOUNTANT'),
    await session('PLATFORM_ADMIN', ['*'], grants),
  ]) {
    denied((await get(id, user.token).expect(403)).body, 'FORBIDDEN');
  }
  const reader = await session('OPS_CSKH', [code], grants);
  const first = await get(id, reader.token).query({ limit: 1 }).expect(200);
  const cursor = first.body.data.next_cursor;
  assert.ok(cursor);
  const where = { id: reader.id, merchant_id: shop };
  await db.user.update({ where, data: { store_scopes: [] } });
  denied((await get(id, reader.token).query({ cursor }).expect(403)).body, 'FORBIDDEN');
  await db.user.update({ where, data: { store_scopes: [id], custom_role_id: null } });
  denied((await get(id, reader.token).query({ cursor }).expect(403)).body, 'FORBIDDEN');
});

test('AC-COM-07-04 isolates the collection and audits indistinguishable missing/foreign probes', async () => {
  const local = await branch();
  const foreign = await branch(other);
  const allowed = await event(local.id);
  for (const overrides of [
    { merchant_id: other },
    { merchant_id: null, id: platformEvent },
    { entity_type: 'user' },
    { action: 'BRANCH_DELETED' },
  ])
    await event(local.id, overrides);
  const probe = randomUUID();
  const foreignRead = await get(foreign.id, owner.token, probe)
    .query({ merchant_id: other })
    .expect(404);
  const missing = await get(randomUUID(), owner.token, probe).expect(404);
  denied(foreignRead.body, 'BRANCH_NOT_FOUND');
  assert.deepEqual(foreignRead.body, missing.body);
  const audits = await db.auditLog.findMany({
    where: {
      merchant_id: shop,
      user_id: owner.id,
      action: 'BRANCH_ACTIVITY_READ_DENIED',
      reason: `correlation_id:${probe}`,
    },
  });
  assert.equal(audits.length, 2);
  for (const audit of audits) {
    assert.equal(audit.entity_type, 'security');
    assert.equal(audit.ip_address, null);
    assert.equal(audit.old_value, null);
    assert.equal(audit.new_value, null);
    assert.doesNotMatch(JSON.stringify(audit), new RegExp(`${foreign.id}|${other}`));
  }
  const result = await get(local.id).query({ merchant_id: other }).expect(200);
  assert.deepEqual(
    result.body.data.items.map((i: { id: string }) => i.id),
    [allowed.id]
  );
});

test('AC-COM-07-07 repeat reads leave an empty branch and its history untouched', async () => {
  const original = await branch();
  for (let i = 0; i < 2; i++) {
    assert.deepEqual((await get(original.id).expect(200)).body.data, {
      items: [],
      next_cursor: null,
    });
  }
  assert.deepEqual(
    await db.branch.findFirst({ where: { id: original.id, merchant_id: shop } }),
    original
  );
  assert.equal(await db.auditLog.count({ where: branchEvents(original.id) }), 0);
});

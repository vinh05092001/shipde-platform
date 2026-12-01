import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';
import { bulkFixture } from './bulk-fixture.test';

test('AC-COM-03-01 activates suspended users and reports successful items', async () => {
  const { suspended, execute } = bulkFixture();
  const data = await execute([suspended.id]);
  assert.equal(suspended.status, 'active');
  assert.deepEqual(data.results, [
    { id: suspended.id, status: 'SUCCEEDED', data: { id: suspended.id, status: 'active' } },
  ]);
  assert.deepEqual(data.succeeded_ids, [suspended.id]);
  assert.deepEqual(data.failed_ids, []);
  assert.equal(data.total_count, 1);
  assert.equal(data.success_count, 1);
  assert.equal(data.failure_count, 0);
  assert.equal(data.is_partial_failure, false);
});

test('AC-COM-03-02 partitions a missing item and a successful sibling', async () => {
  const { suspended, execute, sql } = bulkFixture();
  const missing = randomUUID();
  const data = await execute([missing, suspended.id]);
  assert.equal(suspended.status, 'active');
  assert.deepEqual(data.succeeded_ids, [suspended.id]);
  assert.deepEqual(data.failed_ids, [missing]);
  assert.equal(data.total_count, 2);
  assert.equal(data.success_count, 1);
  assert.equal(data.failure_count, 1);
  assert.equal(data.is_partial_failure, true);
  assert.equal(data.results[0].status, 'FAILED');
  assert.equal(data.results[0].error?.code, 'ITEM_NOT_FOUND');
  assert.match(sql[0], /FOR NO KEY UPDATE/);
  assert.deepEqual(sql.slice(1), ['SAVEPOINT bulk_item_sp_0', 'SAVEPOINT bulk_item_sp_1']);
});

test('AC-COM-03-03 foreign and missing users have identical errors and no mutation', async () => {
  const { foreign, audits, execute } = bulkFixture();
  const data = await execute([foreign.id, randomUUID()]);
  assert.equal(data.total_count, 2);
  assert.equal(data.success_count, 0);
  assert.equal(data.failure_count, 2);
  for (const item of data.results) {
    assert.equal(item.status, 'FAILED');
    assert.equal(item.error?.code, 'ITEM_NOT_FOUND');
    assert.equal(item.data, undefined);
  }
  assert.deepEqual(data.results[0].error, data.results[1].error);
  assert.equal(foreign.status, 'suspended');
  assert.equal(audits.length, 0);
});

test('AC-COM-03-04 denies missing permission before starting a batch', async () => {
  const { suspended, sql, audits, batches, execute } = bulkFixture(false);
  await assert.rejects(
    execute([suspended.id], { idempotency_key: 'denied' }),
    (err) =>
      err instanceof CanonicalApiException && err.getStatus() === 403 && err.code === 'FORBIDDEN'
  );
  assert.deepEqual([sql.length, audits.length, batches.length], [0, 0, 0]);
  assert.equal(suspended.status, 'suspended');
});

test('AC-COM-03-05 requires both store and warehouse scope for each user', async () => {
  const { staff, suspended, users, execute } = bulkFixture();
  const denied = [
    { ...suspended, id: randomUUID(), store_scopes: ['south'] },
    { ...suspended, id: randomUUID(), warehouse_scopes: [] },
    { ...suspended, id: randomUUID(), store_scopes: [] },
  ];
  users.push(...denied);
  const data = await execute([suspended.id, ...denied.map((u) => u.id)], {}, staff);
  assert.deepEqual(data.succeeded_ids, [suspended.id]);
  for (const item of data.results.slice(1)) {
    assert.equal(item.status, 'FAILED');
    assert.equal(item.error?.code, 'SCOPE_FORBIDDEN');
  }
  assert.ok(denied.every((u) => u.status === 'suspended'));
});

test('AC-COM-03-10 enforces owner, self and state guards and revokes suspended staff sessions', async () => {
  const { owner, suspended, staff, users, sessions, execute } = bulkFixture();
  const deactivate = { action: 'deactivate', confirm: true } as const;
  const pending = { ...staff, id: randomUUID(), status: 'pending_verification' };
  users.push(pending);
  const data = await execute([owner.id, staff.id, suspended.id], deactivate);
  assert.equal(data.total_count, 3);
  assert.equal(data.success_count, 1);
  assert.equal(data.failure_count, 2);
  assert.deepEqual(data.succeeded_ids, [staff.id]);
  assert.equal(data.results[0].error?.code, 'SELF_SUSPENSION_PROHIBITED');
  assert.equal(data.results[2].error?.code, 'INVALID_STATUS_TRANSITION');
  assert.equal(staff.status, 'suspended');
  assert.equal(sessions[0].status, 'REVOKED');
  assert.equal(sessions[0].revoked_by, owner.id);
  assert.equal(sessions[0].revoke_reason, 'BULK_DEACTIVATION');
  assert.equal((await execute([pending.id])).results[0].error?.code, 'INVALID_STATUS_TRANSITION');
  assert.equal(pending.status, 'pending_verification');
  staff.store_scopes = staff.warehouse_scopes = ['*'];
  assert.equal((await execute([owner.id], deactivate, staff)).results[0].error?.code, 'FORBIDDEN');
  // A distinct OWNER who is not counted among active owners reaches the last-owner guard.
  suspended.role = 'OWNER';
  suspended.store_scopes = suspended.warehouse_scopes = ['*'];
  assert.equal(
    (await execute([owner.id], deactivate, suspended)).results[0].error?.code,
    'CANNOT_REMOVE_LAST_OWNER'
  );
  assert.equal(owner.status, 'active');
});

test('AC-COM-03-13 writes one masked audit per mutation and skips failed and no-op items', async () => {
  const { suspended, staff, owner, audits, execute } = bulkFixture();
  const data = await execute([suspended.id, staff.id, randomUUID()]);
  assert.deepEqual(data.results[1].data, {
    id: staff.id,
    status: 'active',
    note: 'ALREADY_ACTIVE',
  });
  assert.equal(audits.length, 1);
  const [audit] = audits;
  assert.equal(audit.action, 'USER_ACTIVATED');
  assert.equal(audit.entity_id, suspended.id);
  assert.equal(audit.merchant_id, owner.merchant_id);
  assert.equal(audit.user_id, owner.id);
  assert.deepEqual(audit.old_value, { status: 'suspended' });
  assert.deepEqual(audit.new_value, {
    status: 'active',
    email: 'u**r@example.invalid',
    phone: '090****567',
  });
});

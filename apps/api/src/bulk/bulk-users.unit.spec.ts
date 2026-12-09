import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';
import { bulkFixture } from './bulk-fixture.test';
import { authorizeUser, scopesOverlap } from './bulk-user.executor';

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
  const lockTarget = 'SELECT id FROM users WHERE id = ?::uuid AND merchant_id = ?::uuid FOR UPDATE';
  assert.deepEqual(sql.slice(1), [
    'LOCK_ACTOR',
    'SAVEPOINT bulk_item_sp_0',
    lockTarget,
    'SAVEPOINT bulk_item_sp_1',
    lockTarget,
    'SELECT id FROM merchants WHERE id = ?::uuid FOR KEY SHARE',
    'UPDATE shop_limits SET updated_at = updated_at WHERE merchant_id = ?::uuid',
  ]);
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
  const { owner, suspended, staff, users, sessions, hooks, execute } = bulkFixture();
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
  staff.status = 'active';
  staff.store_scopes = staff.warehouse_scopes = ['*'];
  assert.equal((await execute([owner.id], deactivate, staff)).results[0].error?.code, 'FORBIDDEN');
  // A second OWNER passes the caller re-check, then stops counting as active before the
  // owner count, so the last-owner guard is what blocks the suspension.
  Object.assign(suspended, { role: 'OWNER', status: 'active', store_scopes: ['*'] });
  suspended.warehouse_scopes = ['*'];
  hooks.onLock = (query) => {
    if (query.includes('FROM users')) suspended.status = 'suspended';
  };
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

test('AC-COM-03-04 re-checks the caller after the tenant lock and before any batch', async () => {
  const { owner, suspended, sql, audits, batches, hooks, execute } = bulkFixture();
  // The caller is suspended by a commit that lands while this request waits for the lock.
  hooks.onLock = (query) => {
    if (query.includes('FROM merchants')) owner.status = 'suspended';
  };
  await assert.rejects(
    execute([suspended.id], { idempotency_key: 'revoked-while-waiting' }),
    (err) => err instanceof CanonicalApiException && err.getStatus() === 403
  );
  assert.match(sql[0], /FROM merchants .*FOR NO KEY UPDATE/);
  assert.equal(sql[1], 'LOCK_ACTOR');
  assert.deepEqual([audits.length, batches.length, suspended.status], [0, 0, 'suspended']);
});

test('AC-COM-03-05 locks the target row before reading its scopes', async () => {
  const { staff, suspended, sql, audits, hooks, execute } = bulkFixture();
  // A scope change commits while the target lock waits; the executor must see it.
  hooks.onLock = (query) => {
    if (/FROM users .*FOR UPDATE/.test(query)) suspended.store_scopes = ['south'];
  };
  const data = await execute([suspended.id], {}, staff);
  assert.equal(data.results[0].error?.code, 'SCOPE_FORBIDDEN');
  assert.ok(sql.some((query) => /FROM users .*merchant_id.*FOR UPDATE/.test(query)));
  assert.deepEqual([suspended.status, audits.length], ['suspended', 0]);
});

test('AC-COM-03-05 an unscoped OWNER reaches users with empty or any scopes', async () => {
  const { owner, suspended, users, execute } = bulkFixture();
  // Real owners usually hold no scope lists at all: the system Owner is unscoped.
  owner.store_scopes = [];
  owner.warehouse_scopes = [];
  const unscoped = { ...suspended, id: randomUUID(), store_scopes: [], warehouse_scopes: [] };
  const elsewhere = { ...suspended, id: randomUUID(), store_scopes: ['south'] };
  users.push(unscoped, elsewhere);
  const data = await execute([suspended.id, unscoped.id, elsewhere.id]);
  assert.deepEqual(data.succeeded_ids, [suspended.id, unscoped.id, elsewhere.id]);
  assert.deepEqual(data.failed_ids, []);
  assert.ok([suspended, unscoped, elsewhere].every((u) => u.status === 'active'));
});

test('AC-COM-03-05 a wildcard manager reaches unscoped users; a scoped manager does not', async () => {
  const { staff, suspended, users, execute } = bulkFixture();
  const unscoped = { ...suspended, id: randomUUID(), store_scopes: [], warehouse_scopes: [] };
  users.push(unscoped);
  const scoped = await execute([unscoped.id], {}, staff);
  assert.equal(scoped.results[0].error?.code, 'SCOPE_FORBIDDEN');
  assert.equal(unscoped.status, 'suspended');
  staff.store_scopes = ['*'];
  staff.warehouse_scopes = ['*'];
  const wide = await execute([unscoped.id], {}, staff);
  assert.deepEqual(wide.succeeded_ids, [unscoped.id]);
  assert.equal(unscoped.status, 'active');
});

test('scopesOverlap: owner and wildcard are shop-wide, empty grant or empty target denies', () => {
  assert.equal(scopesOverlap([], [], true), true);
  assert.equal(scopesOverlap([], ['north'], true), true);
  assert.equal(scopesOverlap(['*'], []), true);
  assert.equal(scopesOverlap(['north'], []), false);
  assert.equal(scopesOverlap([], ['north']), false);
  assert.equal(scopesOverlap(['north'], ['south']), false);
  assert.equal(scopesOverlap(['north'], ['south', 'north']), true);
});

test('authorizeUser treats only the OWNER role as unscoped', () => {
  const target = { store_scopes: [], warehouse_scopes: [] };
  const actor = (role: string) => ({
    userId: randomUUID(),
    merchantId: randomUUID(),
    grants: { role, store_scopes: ['north'], warehouse_scopes: ['warehouse'] },
  });
  assert.ok('user' in authorizeUser(actor('OWNER'), 'u1', target));
  const denied = authorizeUser(actor('MANAGER'), 'u1', target);
  assert.ok('failure' in denied && denied.failure.error?.code === 'SCOPE_FORBIDDEN');
});

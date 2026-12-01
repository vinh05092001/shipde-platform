import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CanonicalApiException } from '../auth/auth.service';
import { bulkFixture } from './bulk-fixture.test';

test('AC-COM-03-06 replays a matching reservation through current user scope', async () => {
  const { suspended, owner, batches, audits, execute } = bulkFixture();
  const key = { idempotency_key: 'replay' };
  const first = await execute([suspended.id], key);
  assert.equal(first.success_count, 1);
  assert.deepEqual(await execute([suspended.id.toUpperCase(), suspended.id], key), first);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].status, 'COMPLETED');
  assert.deepEqual(batches[0].results, first);
  owner.warehouse_scopes = [];
  const restricted = await execute([suspended.id], key);
  assert.equal(restricted.results[0].error?.code, 'SCOPE_FORBIDDEN');
  assert.equal(restricted.results[0].data, undefined);
  assert.deepEqual(restricted.failed_ids, [suspended.id]);
  assert.equal(audits.length, 1);
});

test('AC-COM-03-07 rejects a changed payload without another mutation', async () => {
  const { suspended, batches, audits, execute } = bulkFixture();
  const key = { idempotency_key: 'conflict' };
  const original = await execute([suspended.id], key);
  await assert.rejects(
    execute([suspended.id], { ...key, action: 'deactivate', confirm: true }),
    (err) =>
      err instanceof CanonicalApiException &&
      err.getStatus() === 409 &&
      err.code === 'IDEMPOTENCY_CONFLICT'
  );
  assert.equal(suspended.status, 'active');
  assert.equal(audits.length, 1);
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].results, original);
});

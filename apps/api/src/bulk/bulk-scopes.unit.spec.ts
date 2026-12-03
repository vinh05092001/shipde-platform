import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';
import { validateBulkActionDto } from './bulk.dto';
import { bulkFixture } from './bulk-fixture.test';

const assign = (params: Record<string, unknown>) => ({
  action: 'assign_scopes' as const,
  params,
});

test('AC-COM-03-11 a scoped caller grants only scopes it holds, item by item', async () => {
  const { staff, suspended, users, audits, execute } = bulkFixture();
  const wide = { ...suspended, id: randomUUID(), store_scopes: ['north', 'east'] };
  const coOwner = { ...suspended, id: randomUUID(), role: 'OWNER', status: 'active' };
  users.push(wide, coOwner);
  const narrowed = await execute(
    [wide.id, coOwner.id, randomUUID()],
    assign({ store_scopes: ['north'] }),
    staff
  );
  assert.deepEqual(narrowed.succeeded_ids, [wide.id]);
  assert.deepEqual(wide.store_scopes, ['north']);
  assert.deepEqual(wide.warehouse_scopes, ['warehouse']);
  assert.equal(narrowed.results[1].error?.code, 'FORBIDDEN');
  assert.equal(narrowed.results[2].error?.code, 'ITEM_NOT_FOUND');
  assert.equal(narrowed.is_partial_failure, true);

  for (const params of [{ store_scopes: ['south'] }, { warehouse_scopes: ['*'] }]) {
    const denied = await execute([suspended.id], assign(params), staff);
    assert.equal(denied.results[0].error?.code, 'PRIVILEGE_ESCALATION_DENIED');
    assert.equal(denied.results[0].data, undefined);
  }
  assert.deepEqual(
    [suspended.store_scopes, suspended.warehouse_scopes],
    [['north'], ['warehouse']]
  );
  assert.equal(audits.length, 1);
});

test('AC-COM-03-05 assign_scopes keeps the per-user scope check', async () => {
  const { staff, suspended, users, execute } = bulkFixture();
  const outside = { ...suspended, id: randomUUID(), store_scopes: ['south'] };
  users.push(outside);
  const data = await execute([outside.id], assign({ store_scopes: ['north'] }), staff);
  assert.equal(data.results[0].error?.code, 'SCOPE_FORBIDDEN');
  assert.deepEqual(outside.store_scopes, ['south']);
});

test('AC-COM-03-13 one masked audit per changed user and none for an unchanged one', async () => {
  const { owner, staff, suspended, audits, execute } = bulkFixture();
  const branch = randomUUID();
  const data = await execute(
    [suspended.id, staff.id],
    assign({ store_scopes: [branch, 'north'], warehouse_scopes: ['warehouse'] })
  );
  assert.deepEqual(data.succeeded_ids, [suspended.id, staff.id]);
  assert.deepEqual(suspended.store_scopes, [branch, 'north']);
  assert.equal(audits.length, 2);
  assert.equal(audits[0].action, 'USER_SCOPE_UPDATED');
  assert.equal(audits[0].user_id, owner.id);
  assert.equal(audits[0].entity_id, suspended.id);
  assert.deepEqual(audits[0].old_value, {
    store_scopes: ['[REDACTED]'],
    warehouse_scopes: ['[REDACTED]'],
  });
  assert.deepEqual(audits[0].new_value, {
    store_scopes: [branch, '[REDACTED]'],
    warehouse_scopes: ['[REDACTED]'],
    // TASK-AI-268: a non-UUID correlation id is not kept in the audit row.
    correlation_id: null,
  });
  assert.doesNotMatch(JSON.stringify(audits), /north|warehouse"|0901234567|example\.invalid/);

  const again = await execute([staff.id], assign({ store_scopes: [branch, 'north'] }));
  assert.equal((again.results[0].data as { note?: string }).note, 'UNCHANGED');
  assert.equal(audits.length, 2);
});

function rejects(params: unknown, field: string, code: string) {
  const input = { entity_type: 'users', action: 'assign_scopes', ids: [randomUUID()], params };
  assert.throws(
    () => validateBulkActionDto(input, 2),
    (err: unknown) =>
      err instanceof CanonicalApiException &&
      err.getStatus() === 400 &&
      err.code === 'VALIDATION_ERROR' &&
      err.fields?.some((f) => f.field === field && f.code === code) === true
  );
}

test('AC-COM-03-11 validates scope params before any execution', () => {
  rejects(undefined, 'params', 'REQUIRED');
  rejects({ reason: 'x' }, 'params', 'REQUIRED');
  rejects({ store_scopes: [] }, 'params.store_scopes', 'EMPTY_SCOPE_LIST');
  rejects({ store_scopes: null }, 'params.store_scopes', 'INVALID_TYPE');
  rejects({ warehouse_scopes: 'north' }, 'params.warehouse_scopes', 'INVALID_TYPE');
  rejects({ store_scopes: ['<b>'] }, 'params.store_scopes[0]', 'INVALID_CHARACTERS');
  rejects({ store_scopes: [' north'] }, 'params.store_scopes[0]', 'INVALID_CHARACTERS');
  const dto = validateBulkActionDto(
    {
      entity_type: 'users',
      action: 'assign_scopes',
      ids: [randomUUID()],
      params: { store_scopes: ['north', 'north'] },
    },
    2
  );
  assert.deepEqual(dto.params, { store_scopes: ['north'] });
  assert.equal(dto.confirm, false);
});

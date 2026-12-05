import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateCreateExportJobDto as validate } from './exports.dto';

const csv = { resource: 'users', format: 'csv' };

test('AC-COM-05-10 accepts users, warehouses and audit-log CSV and rejects deferred requests', () => {
  assert.ok(validate(csv).valid);
  const warehouses = { ...csv, resource: 'warehouses' };
  assert.ok(validate({ ...warehouses, filters: { status: 'active', clamp: true } }).valid);
  assert.ok(
    validate({ ...warehouses, filters: { role: 'OWNER' } }).errors.some(
      (e) => e.field === 'filters.role' && e.code === 'UNSUPPORTED_FILTER'
    )
  );
  assert.ok(validate({ ...csv, resource: 'audit_logs' }).valid);
  for (const resource of ['ledgers', 'unknown', 'constructor']) {
    const result = validate({ ...csv, resource });
    assert.equal(result.valid, false);
    assert.ok(
      result.errors.some((e) => e.field === 'resource' && e.code === 'UNSUPPORTED_RESOURCE')
    );
  }
  for (const format of ['xlsx', 'pdf', 'unknown']) {
    const result = validate({ ...csv, format });
    assert.equal(result.valid, false);
    assert.ok(result.errors.some((e) => e.field === 'format' && e.code === 'UNSUPPORTED_FORMAT'));
  }
  assert.equal(validate({ ...csv, sync: false }).valid, false);
  assert.equal(validate({ ...csv, filters: { city: 'test' } }).valid, false);
  assert.ok(validate({ ...csv, filters: { role: 'OWNER' } }).valid);
  assert.ok(
    validate({ ...csv, filters: { role: 'unknown' } }).errors.some(
      (e) => e.field === 'filters.role'
    )
  );
  for (const field of ['resource', 'format']) {
    assert.ok(validate({ ...csv, [field]: '' }).errors.some((e) => e.code === 'REQUIRED'));
  }
});

test('AC-COM-05-11 returns field errors for non-string inputs', () => {
  for (const value of [1, true, [], {}]) {
    for (const field of ['resource', 'format', 'role', 'status']) {
      const body =
        field in csv ? { ...csv, [field]: value } : { ...csv, filters: { [field]: value } };
      const result = validate(body);
      assert.equal(result.valid, false);
      assert.ok(
        result.errors.some(
          (e) =>
            e.field === (field in csv ? field : 'filters.' + field) && e.code === 'INVALID_TYPE'
        )
      );
    }
  }
});

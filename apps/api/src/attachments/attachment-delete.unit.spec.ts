import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requireDeleteConfirmation } from './delete-confirmation';

test('AC-16: a single literal confirmation is required; clients cannot supply ownership or multiple IDs', () => {
  requireDeleteConfirmation({ confirm: true });
  for (const value of [
    null,
    undefined,
    [],
    true,
    'true',
    1,
    {},
    { confirm: 1 },
    Object.create({ confirm: true }),
  ]) {
    assert.throws(() => requireDeleteConfirmation(value), { code: 'CONFIRMATION_REQUIRED' });
  }
  for (const field of ['ids', 'merchant_id', 'entity_id', 'storage_key']) {
    assert.throws(() => requireDeleteConfirmation({ confirm: true, [field]: 'untrusted' }), {
      code: 'VALIDATION_ERROR',
    });
  }
});

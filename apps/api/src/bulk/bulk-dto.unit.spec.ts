import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';
import { validateBulkActionDto } from './bulk.dto';

const request = { entity_type: 'users', action: 'activate', ids: [randomUUID()] };

function rejects(input: unknown, code: string, fieldCode?: string) {
  assert.throws(
    () => validateBulkActionDto(input, 2),
    (err: unknown) =>
      err instanceof CanonicalApiException &&
      err.getStatus() === 400 &&
      err.code === code &&
      (!fieldCode || err.fields?.some((field) => field.code === fieldCode) === true)
  );
}

test('AC-COM-03-08 validates ID bounds and UUIDs', () => {
  rejects({ ...request, ids: [] }, 'VALIDATION_ERROR', 'EMPTY_ID_LIST');
  rejects(
    { ...request, ids: [randomUUID(), randomUUID(), randomUUID()] },
    'VALIDATION_ERROR',
    'MAX_ITEMS_EXCEEDED'
  );
  rejects({ ...request, ids: ['invalid'] }, 'VALIDATION_ERROR', 'INVALID_UUID');
  assert.equal(
    validateBulkActionDto({ ...request, ids: [randomUUID(), randomUUID()] }, 2).ids.length,
    2
  );
});

test('AC-COM-03-09 requires explicit confirmation to deactivate', () => {
  const deactivate = { ...request, action: 'deactivate' };
  rejects(deactivate, 'CONFIRMATION_REQUIRED');
  rejects({ ...deactivate, confirm: false }, 'CONFIRMATION_REQUIRED');
  const dto = validateBulkActionDto(
    { ...deactivate, confirm: true, params: { reason: 'Scheduled rotation' } },
    2
  );
  assert.equal(dto.confirm, true);
  assert.equal(dto.params?.reason, 'Scheduled rotation');
});

test('AC-COM-03-14 rejects unsupported entities and deferred actions', () => {
  for (const entity_type of ['orders', 'shipments', 'carrier_accounts', 'branches', 'warehouses']) {
    rejects({ ...request, entity_type }, 'UNSUPPORTED_BULK_ENTITY');
  }
  for (const action of ['assign_scopes', 'export_csv']) {
    rejects(
      { ...request, action, params: { store_scopes: ['*'] } },
      'VALIDATION_ERROR',
      'INVALID_ACTION'
    );
  }
});

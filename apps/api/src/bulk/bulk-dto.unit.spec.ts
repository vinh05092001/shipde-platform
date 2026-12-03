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

test('BR-USR-07 requires a nonblank reason to deactivate', () => {
  const deactivate = { ...request, action: 'deactivate', confirm: true };
  for (const params of [undefined, {}, { reason: '' }, { reason: '   ' }]) {
    rejects({ ...deactivate, params }, 'VALIDATION_ERROR', 'REQUIRED');
  }
});

test('AC-COM-03-14 rejects unsupported entities and deferred actions', () => {
  const entities = ['orders', 'shipments', 'carrier_accounts', 'invoices'];
  for (const entity_type of entities) {
    rejects({ ...request, entity_type }, 'UNSUPPORTED_BULK_ENTITY');
  }
  // assign_scopes ships in Slice A2 and export_csv in A3; other actions stay unsupported.
  rejects(
    { ...request, action: 'delete', params: { store_scopes: ['*'] } },
    'VALIDATION_ERROR',
    'INVALID_ACTION'
  );
});

test('A4 accepts branches and warehouses without scope assignment or a reason', () => {
  for (const entity_type of ['branches', 'warehouses']) {
    const shop = { ...request, entity_type };
    rejects({ ...shop, action: 'deactivate' }, 'CONFIRMATION_REQUIRED');
    const dto = validateBulkActionDto({ ...shop, action: 'deactivate', confirm: true }, 2);
    assert.equal(dto.entity_type, entity_type);
    assert.equal(validateBulkActionDto({ ...shop, action: 'export_csv' }, 2).action, 'export_csv');
    rejects(
      { ...shop, action: 'assign_scopes', params: { store_scopes: ['*'] } },
      'VALIDATION_ERROR',
      'INVALID_ACTION'
    );
  }
});

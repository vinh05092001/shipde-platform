import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeCheckScopeResponse,
  scopeCheckFailureOf,
  validateScopeCheckForm,
} from '../features/scope-check/scope-check-api';

const USER_ID = '00000000-0000-4000-8000-0000000000u1'.replace('u', 'a');

describe('validateScopeCheckForm (FEAT-RBAC-02 Slice B2)', () => {
  it('requires at least one non-empty target scope and trims whitespace', () => {
    const empty = validateScopeCheckForm({ storeId: ' ', warehouseId: '', carrierAccountId: '' });
    assert.equal(empty.ok, false);
    // Event audit 08/12: the message names the field to mark invalid and focus.
    assert.equal(!empty.ok && empty.field, 'storeId');
    const longWarehouse = validateScopeCheckForm({
      storeId: '',
      warehouseId: 'w'.repeat(65),
      carrierAccountId: '',
    });
    assert.equal(!longWarehouse.ok && longWarehouse.field, 'warehouseId');

    const valid = validateScopeCheckForm({
      storeId: ' store_hcm_01 ',
      warehouseId: '',
      carrierAccountId: 'ca_ghn_01',
    });
    assert.deepEqual(valid, {
      ok: true,
      payload: { store_id: 'store_hcm_01', carrier_account_id: 'ca_ghn_01' },
    });
  });

  it('rejects values exceeding 64 characters or containing HTML/control characters', () => {
    assert.equal(
      validateScopeCheckForm({
        storeId: 'a'.repeat(65),
        warehouseId: '',
        carrierAccountId: '',
      }).ok,
      false
    );
    assert.equal(
      validateScopeCheckForm({
        storeId: '<script>',
        warehouseId: '',
        carrierAccountId: '',
      }).ok,
      false
    );
    assert.equal(
      validateScopeCheckForm({
        storeId: 'store\u00001',
        warehouseId: '',
        carrierAccountId: '',
      }).ok,
      false
    );
  });
});

describe('decodeCheckScopeResponse (FEAT-RBAC-02 Slice B2)', () => {
  it('decodes a valid CheckScopeResponse payload', () => {
    const decoded = decodeCheckScopeResponse({
      data: {
        authorized: true,
        user_id: USER_ID,
        role: 'OWNER',
        store_scopes: ['*'],
        warehouse_scopes: ['wh_hn_01'],
        carrier_account_scopes: ['*'],
      },
      meta: { correlation_id: 'corr-scope-1' },
    });
    assert.ok(decoded);
    assert.equal(decoded.data.authorized, true);
    assert.equal(decoded.data.role, 'OWNER');
    assert.deepEqual(decoded.data.store_scopes, ['*']);
    assert.equal(decoded.correlationId, 'corr-scope-1');
  });

  it('returns null for malformed or off-contract payloads', () => {
    assert.equal(decodeCheckScopeResponse(null), null);
    assert.equal(
      decodeCheckScopeResponse({
        data: {
          authorized: 'yes',
          user_id: USER_ID,
          role: 'OWNER',
          store_scopes: [],
          warehouse_scopes: [],
          carrier_account_scopes: [],
        },
        meta: { correlation_id: 'corr-1' },
      }),
      null
    );
    assert.equal(
      decodeCheckScopeResponse({
        data: {
          authorized: true,
          user_id: 'not-a-uuid',
          role: 'OWNER',
          store_scopes: [],
          warehouse_scopes: [],
          carrier_account_scopes: [],
        },
        meta: { correlation_id: 'corr-1' },
      }),
      null
    );
  });
});

describe('scopeCheckFailureOf (FEAT-RBAC-02 Slice B2)', () => {
  it('maps HTTP statuses to closed failure states', () => {
    assert.equal(scopeCheckFailureOf(401), 'expired');
    assert.equal(scopeCheckFailureOf(403), 'forbidden');
    assert.equal(scopeCheckFailureOf(400), 'validation');
    assert.equal(scopeCheckFailureOf(503), 'unavailable');
    assert.equal(scopeCheckFailureOf(0), 'unavailable');
  });
});

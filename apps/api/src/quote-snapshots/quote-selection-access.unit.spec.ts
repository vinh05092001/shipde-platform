import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { selectionInScope } from './quote-selection-access';
import { answer } from './quote-selection.service';
import { failure, harness, ids, quoted } from './quote-selection.unit-support';

const ALL = { all: true, ids: [] };
const NONE = { all: false, ids: [] };
const scoped = {
  store_scopes: ['*'],
  warehouse_scopes: ['WH-OTHER'],
  carrier_account_scopes: ['*'],
};

test('AC-QTE-03-11 selection needs both permissions, the order in write scope and the account in scope', async () => {
  // The Accountant holds the quote permission with order:view only (RBAC matrix: view).
  const accountant = harness(async () => quoted(), {
    role: 'ACCOUNTANT',
    perms: ['shipment:quote_carrier', 'order:view'],
  });
  const denied = await failure(accountant.select());
  assert.deepEqual([denied.status, denied.code], [403, 'FORBIDDEN']);
  assert.equal(accountant.calls.length, 0);

  const outside = harness(async () => quoted(), { role: 'OPS_CSKH', scopes: scoped });
  const hidden = await failure(outside.select());
  assert.deepEqual(
    [hidden.status, hidden.code, hidden.fields],
    [404, 'RESOURCE_NOT_FOUND', ['id']]
  );
  assert.equal(outside.calls.length, 0, 'an out-of-scope order never reaches the carrier');

  const noAccount = harness(async () => quoted(), { account: false });
  const missing = await failure(noAccount.select());
  assert.deepEqual([missing.status, missing.fields], [404, ['carrier_account_id']]);
  assert.equal(noAccount.calls.length, 0);

  // A non-owner's account lookup carries the carrier-account scope clause.
  const operator = harness(async () => quoted(), {
    role: 'OPS_CSKH',
    scopes: {
      store_scopes: ['*'],
      warehouse_scopes: ['WH-A'],
      carrier_account_scopes: [ids.account],
    },
  });
  await operator.select();
  const where = operator.accountWheres[0] as { AND: Array<Record<string, unknown>> };
  assert.deepEqual(where.AND[1].id, { in: [ids.account] });
  assert.equal(operator.rows.length, 1);

  // Tenant-wide search widens reads only; the unscoped choose on an order without origin.
  const origin = { branch_id: null, warehouse_id: null };
  assert.equal(
    selectionInScope({ tenantWide: true, branches: NONE, warehouses: NONE }, origin),
    false
  );
  assert.equal(
    selectionInScope({ tenantWide: false, branches: ALL, warehouses: ALL }, origin),
    true
  );
  const unscopedOwner = harness(async () => quoted(), { order: origin });
  assert.equal((await unscopedOwner.select()).replayed, false);
});

test('AC-QTE-03-12 a read shows bodies only with pii:unmask and always the digests and integrity', async () => {
  const h = harness(async () => quoted());
  const { snapshot } = await h.select();
  const full = await h.service.read(h.actor, snapshot.id);
  assert.equal(full.request.body !== null && full.response.body !== null, true);
  assert.equal(full.integrity, 'VERIFIED');

  const masked = harness(async () => quoted(), {
    perms: ['order:view', 'shipment:quote_carrier', 'order:view_create'],
  });
  const chosen = await masked.select();
  assert.deepEqual([chosen.snapshot.request.body, chosen.snapshot.response.body], [null, null]);
  const read = await masked.service.read(masked.actor, chosen.snapshot.id);
  assert.deepEqual([read.request.body, read.response.body], [null, null]);
  assert.match(read.request.sha256, /^[0-9a-f]{64}$/);
  assert.equal(read.response.sha256, snapshot.response.sha256);

  const tampered = answer(
    { ...full, request: { ...full.request }, integrity: 'MISMATCH' } as never,
    false
  );
  assert.deepEqual([tampered.integrity, tampered.request.body], ['MISMATCH', null]);

  const outside = harness(async () => quoted(), { role: 'OPS_CSKH', scopes: scoped });
  outside.rows.push(...h.rows);
  for (const id of [snapshot.id, randomUUID(), 'invalid']) {
    const error = await failure(outside.service.read(outside.actor, id));
    assert.deepEqual([error.status, error.code], [404, 'RESOURCE_NOT_FOUND']);
  }
  const noView = harness(async () => quoted(), { perms: ['shipment:quote_carrier'] });
  noView.rows.push(...h.rows);
  assert.equal((await failure(noView.service.read(noView.actor, snapshot.id))).status, 403);
});

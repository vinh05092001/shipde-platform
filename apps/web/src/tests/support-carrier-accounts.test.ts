import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAccount } from '@/features/carriers/accounts/api';
import {
  readConnectResult,
  type ConnectReceipt,
} from '@/features/carriers/accounts/connect-result';
import { supportConnectionLabel } from '@/features/carriers/accounts/SupportConnectionLabel';
import { canRotate } from '@/features/carriers/credential/labels';

const id = '53ef4798-28e0-4d30-a328-94ef700f8cbc';
const attribution = { staff_name: 'An', connected_at: '2026-12-01T23:30:00Z' };
const row = {
  id,
  scope: { shop_id: id, warehouse_id: null },
  alias: 'Kho A',
  carrier_code: 'GHTK',
  status: 'ACTIVE',
  health: 'UNKNOWN',
  permission_profile: 'OBSERVE',
  environment: 'production',
  created_at: attribution.connected_at,
};

test('owner attribution accepts dated staff records and legacy rows', () => {
  assert.ok(isAccount(row));
  assert.ok(isAccount({ ...row, connected_by_support: attribution }));
  assert.equal(
    isAccount({ ...row, connected_by_support: { ...attribution, connected_at: 'invalid' } }),
    false
  );
  assert.match(
    supportConnectionLabel(attribution),
    /^Kết nối bởi nhân viên ShipDe An lúc .*06:30|^Kết nối bởi nhân viên ShipDe An lúc .*6:30/
  );
});

test('support rotation accepts an eligible GHTK account and excludes revoked accounts', () => {
  assert.ok(canRotate(row, true));
  assert.equal(canRotate({ ...row, status: 'REVOKED' }, true), false);
  assert.equal(canRotate(row), false);
});

test('support result polling distinguishes lost authorization from a missing receipt', async (t) => {
  const receipt: ConnectReceipt = {
    resource_id: id,
    command_id: id,
    alias: row.alias,
    carrier: 'GHTK',
    environment: 'production',
  };
  let status = 403;
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status }));
  const poll = () => readConnectResult(null, receipt, new AbortController().signal, id);
  assert.equal(await poll(), 'forbidden');
  status = 404;
  assert.equal(await poll(), 'not-found');
});

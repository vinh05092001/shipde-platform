import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { accountLabel, decodeAccountNames } from '@/features/settlement-policies/account-names';

// FEAT-SET-01 Slice B2 (D18): carrier account names are read strictly and are all-or-nothing,
// from the safe options list (GET /api/v1/carrier-accounts/options).
const A = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAA1234';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb5678';
const row = (over: Record<string, unknown> = {}) => ({
  id: A,
  carrier_code: 'GHN',
  alias: 'Kho Hà Nội',
  environment: 'production',
  permission_profile: 'OBSERVE',
  status: 'ACTIVE',
  warehouse_id: null,
  ...over,
});

test('AC-SET-01-22: names show carrier, alias and the id tail, keyed by the lower-case id', () => {
  const names = decodeAccountNames({
    data: [row(), row({ id: B, carrier_code: 'VIETTEL_POST', alias: 'Kho Hà Nội' })],
    meta: { correlation_id: 'c', page: 1, page_size: 200 },
  });
  assert.deepEqual(names, [
    { id: A.toLowerCase(), label: 'GHN · Kho Hà Nội · …aa1234' },
    { id: B, label: 'Viettel Post · Kho Hà Nội · …bb5678' },
  ]);
  assert.deepEqual(decodeAccountNames({ data: [] }), []);
  assert.equal(accountLabel('JT', 'Kho', B), 'J&T Express · Kho · …bb5678');
});

test('AC-SET-01-22: any malformed row or envelope gives no names at all', () => {
  for (const body of [
    null,
    { data: null },
    { data: [row({ id: 'acc-1' })] },
    { data: [row(), row({ carrier_code: 'DHL' })] },
    { data: [row({ alias: null })] },
    { data: [row({ token: 'secret' })] },
    { data: [row({ warehouse_id: undefined })] },
    { data: ['x'] },
    [row()],
  ])
    assert.equal(decodeAccountNames(body), null, JSON.stringify(body));
});

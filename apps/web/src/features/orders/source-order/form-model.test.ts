import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildInput, pickSenderWarehouse } from './form-model';
import type { AddressDraft, AddressResolution } from '../../addresses/address-state';

const draft = { province: ' TP HCM ', district: ' Quận 1 ', ward: ' Bến Nghé ' };
const values = {
  source_order_code: 'TEST-01',
  warehouse_id: 'wh',
  'recipient.name': 'Người nhận',
  'recipient.phone': '0900000000',
  'address.line1': ' Đường thử ',
  'parcels[0].weight_gram': '300',
  'parcels[0].declared_value_vnd': '0',
  expected_cod_vnd: '0',
  fee_payer: 'SHOP',
  prohibited_goods_acknowledged: 'true',
};
const build = (resolution: AddressResolution, address: AddressDraft = draft) =>
  buildInput(values, [{ name: 'Hàng thử', quantity: '1', sku: '' }], {
    draft: address,
    resolution,
  });

test('manual create keeps raw address text and sends codes only for a confirmed candidate', () => {
  const manual = { line1: values['address.line1'], ...draft };
  for (const resolution of [
    { status: 'UNCHECKED' },
    { status: 'NOT_FOUND', unmatched_level: 'WARD' },
  ] as const)
    assert.deepEqual(build(resolution).input?.address, manual);
  const candidate = {
    province: { code: '79', name: 'Thành phố Hồ Chí Minh' },
    district: null,
    ward: { code: '26734', name: 'Phường Bến Nghé' },
  };
  assert.deepEqual(
    build({ status: 'CONFIRMED', candidate, reference_version: 'release-2' }).input?.address,
    {
      ...manual,
      canonical: {
        reference_version: 'release-2',
        province_code: '79',
        district_code: null,
        ward_code: '26734',
      },
    }
  );
});

test('a known ambiguity and missing manual fields both block the same save', () => {
  const built = build({ status: 'NEEDS_CHOICE', candidate_count: 2 }, { ...draft, district: ' ' });
  assert.equal(built.input, null);
  assert.ok(built.errors['address.canonical']);
  assert.ok(built.errors['address.district']);
});

test('preselects the profile default warehouse, else the shop default, else the first', () => {
  const list = [
    { id: 'a', is_default: false },
    { id: 'b', is_default: true },
    { id: 'c', is_default: false },
  ];
  assert.equal(pickSenderWarehouse(list, 'c')?.id, 'c');
  assert.equal(pickSenderWarehouse(list, null)?.id, 'b');
  assert.equal(pickSenderWarehouse(list, 'not-listed')?.id, 'b');
  assert.equal(pickSenderWarehouse([list[0], list[2]])?.id, 'a');
  assert.equal(pickSenderWarehouse([], 'c'), undefined);
});

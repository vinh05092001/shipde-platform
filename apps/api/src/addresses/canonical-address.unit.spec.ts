import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { orderData } from '../orders/orders.create.service';
import { manualOrderInput } from '../orders/order-input';
import { warehouseCodesOnCreate, warehouseCodesOnUpdate } from '../warehouses/warehouse-canonical';
import { NO_CODES, parseCanonicalChoice, resolveCanonical } from './canonical-address';
import { SEED_REFERENCE, type ReferenceSet } from './reference-store';
import type { ReferenceUnit } from './reference-units';

const unit = (
  code: string,
  level: ReferenceUnit['level'],
  type: string,
  name: string,
  parent: string | null
) =>
  ({
    code,
    level,
    type,
    name,
    parent,
    aliases: level === 'PROVINCE' ? ['hcm'] : [],
  }) as ReferenceUnit;

/** A two-tier release like v2.1.0: wards hang off the province; "An Khánh" is a ward and a commune. */
const V1: ReferenceSet = {
  version: 'v2.1.0+aaaaaaaaaaaa',
  units: [
    unit('79', 'PROVINCE', 'Thành phố', 'Hồ Chí Minh', null),
    unit('26740', 'WARD', 'Phường', 'Bến Nghé', '79'),
    unit('27001', 'WARD', 'Phường', 'An Khánh', '79'),
    unit('27002', 'WARD', 'Xã', 'An Khánh', '79'),
  ],
};
/** A later release that renumbered Bến Nghé. */
const V2: ReferenceSet = {
  version: 'v2.2.0+bbbbbbbbbbbb',
  units: [
    unit('79', 'PROVINCE', 'Thành phố', 'Hồ Chí Minh', null),
    unit('26999', 'WARD', 'Phường', 'Bến Nghé', '79'),
  ],
};
const text = (ward: string) => ({ province: 'Tp HCM', district: 'Quận 1', ward });
const choice = (ward_code: string | null, reference_version = V1.version) => ({
  reference_version,
  province_code: '79',
  district_code: null,
  ward_code,
});

function refusal(run: () => unknown) {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    const body = error.getResponse() as {
      error: { code: string; fields: { field: string; code: string }[] };
    };
    return [
      error.getStatus(),
      body.error.code,
      ...body.error.fields.map((f) => `${f.field}:${f.code}`),
    ];
  }
  assert.fail('expected a refusal');
}

test('AC-ADR-01-09: an ambiguous address is refused until a candidate is confirmed', () => {
  assert.deepEqual(
    refusal(() => resolveCanonical(text('An Khánh'), null, V1, 'address.canonical')),
    [400, 'VALIDATION_ERROR', 'address.canonical:CONFIRMATION_REQUIRED']
  );
  assert.deepEqual(resolveCanonical(text('An Khánh'), choice('27002'), V1, 'address.canonical'), {
    reference_version: V1.version,
    province_code: '79',
    district_code: null,
    ward_code: '27002',
  });
  // A code that is not a candidate of this text, or a choice from another version, is never stored.
  assert.deepEqual(
    refusal(() => resolveCanonical(text('An Khánh'), choice('26740'), V1, 'address.canonical')),
    [400, 'VALIDATION_ERROR', 'address.canonical:NOT_A_CANDIDATE']
  );
  assert.deepEqual(
    refusal(() => resolveCanonical(text('Bến Nghé'), choice('26740'), V2, 'address.canonical')),
    [400, 'VALIDATION_ERROR', 'address.canonical.reference_version:REFERENCE_CHANGED']
  );
  assert.deepEqual(
    refusal(() => resolveCanonical(text('Thủ Thiêm'), choice('26740'), V1, 'address.canonical')),
    [400, 'VALIDATION_ERROR', 'address.canonical:NOT_A_CANDIDATE']
  );
});

test('AC-ADR-01-09: one match is stored, no match keeps the text only, the seed stores nothing', () => {
  // Two-tier release: the district text is kept but not matched (D12.4).
  assert.equal(
    resolveCanonical(text('Bến Nghé'), null, V1, 'address.canonical').ward_code,
    '26740'
  );
  assert.deepEqual(resolveCanonical(text('Thủ Thiêm'), null, V1, 'address.canonical'), NO_CODES);
  const seedText = { province: 'HCM', district: 'Quận 1', ward: 'Bến Nghé' };
  assert.deepEqual(resolveCanonical(seedText, null, SEED_REFERENCE, 'address.canonical'), NO_CODES);
});

test('D12.1: a choice is a closed object of codes, never echoed', () => {
  assert.deepEqual(parseCanonicalChoice(undefined, 'c'), { choice: null, errors: [] });
  // Round 10: explicit null is "no choice" only where the schema is nullable (warehouse bodies);
  // the order address schema is not, so null there is a field error (D12.1).
  assert.deepEqual(parseCanonicalChoice(null, 'c', true), { choice: null, errors: [] });
  assert.deepEqual(
    parseCanonicalChoice(null, 'address.canonical').errors.map((e) => `${e.field}:${e.code}`),
    ['address.canonical:INVALID']
  );
  const codes = (value: unknown) =>
    parseCanonicalChoice(value, 'c').errors.map((e) => `${e.field}:${e.code}`);
  assert.deepEqual(codes({ ...choice('27002'), phone: '0901234567' }), ['c:UNKNOWN_FIELD']);
  assert.deepEqual(codes({ ...choice('27002'), ward_code: 'Bến Nghé' }), ['c.ward_code:INVALID']);
  assert.deepEqual(codes({ ...choice('27002'), province_code: 79 }), ['c.province_code:INVALID']);
  assert.deepEqual(codes({ ...choice('27002'), reference_version: '' }), [
    'c.reference_version:INVALID',
  ]);
  assert.deepEqual(codes([]), ['c:INVALID']);
  const order = manualOrderInput({
    source_order_code: 'MAN-1',
    warehouse_id: '00000000-0000-4000-8000-000000000001',
    recipient: { name: 'A', phone: '0901234567' },
    address: { line1: 'x', ...text('An Khánh'), canonical: choice('27002') },
    items: [{ name: 'Áo', quantity: 1 }],
    parcels: [{ weight_gram: 1, declared_value_vnd: 0 }],
    expected_cod_vnd: 0,
    fee_payer: 'SHOP',
  });
  assert.deepEqual(order.address.canonical, choice('27002'));
  const codesOf = resolveCanonical(
    order.address,
    order.address.canonical ?? null,
    V1,
    'address.canonical'
  );
  const row = orderData(order, 'm', { userId: 'u' } as never, 'manual', codesOf);
  assert.deepEqual(
    [
      row.recipient_address_reference,
      row.recipient_province_code,
      row.recipient_ward_code,
      row.recipient_ward,
    ],
    [V1.version, '79', '27002', 'An Khánh']
  );
});

test('AC-ADR-01-10: stored warehouse codes survive a version change until the text changes', async () => {
  let active = V1;
  const store = { held: async () => active };
  // The writing transaction: the stub store holds the version itself.
  const tx = {} as never;
  const created = await warehouseCodesOnCreate(
    store,
    { city: 'HCM', district: 'Quận 1', ward: 'Bến Nghé' },
    null,
    tx
  );
  assert.deepEqual(created, {
    address_reference: V1.version,
    province_code: '79',
    district_code: null,
    ward_code: '26740',
  });
  active = V2;
  const stored = { city: 'HCM', district: 'Quận 1', ward: 'Bến Nghé' };
  // Same text re-sent with other fields: nothing is matched again, the V1 codes stay.
  assert.equal(
    await warehouseCodesOnUpdate(store, { ...stored, ward: ' Bến Nghé ' }, stored, null, tx),
    null
  );
  // New text rewrites every column; a miss clears the old codes instead of keeping them.
  assert.equal(
    (await warehouseCodesOnUpdate(store, { ward: 'Phường Bến Nghé' }, stored, null, tx))?.ward_code,
    '26999'
  );
  assert.deepEqual(await warehouseCodesOnUpdate(store, { ward: 'Thủ Thiêm' }, stored, null, tx), {
    address_reference: null,
    province_code: null,
    district_code: null,
    ward_code: null,
  });
  await assert.rejects(
    warehouseCodesOnCreate({ held: () => Promise.reject(new Error('db down')) }, stored, null, tx),
    (error: CanonicalApiException) => error.getStatus() === 503
  );
});

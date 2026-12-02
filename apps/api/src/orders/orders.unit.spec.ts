import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { Order, OrderItem } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { manualOrderInput } from './order-input';
import type { ActorContext } from '../rbac/rbac.dto';
import { orderInScope, orderOrigin, orderScopes, orderWritable } from './order-scope';
import { orderView } from './order-view';

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const W2 = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const W3 = '1d8f6e5b-4c3d-4e2f-9a0b-2c3d4e5f6071';
const B1 = '9b2d3c4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';

const valid = () => ({
  source_order_code: 'MAN-0001',
  warehouse_id: '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11',
  recipient: { name: 'Nguyễn Văn A', phone: '0901 234 567' },
  address: { line1: ' 12 Lê Lợi ', province: 'Hồ Chí Minh', district: 'Quận 1', ward: 'Bến Nghé' },
  items: [{ name: 'Áo thun', quantity: 2 }],
  parcels: [{ weight_gram: 500, declared_value_vnd: 250000 }],
  expected_cod_vnd: 300000,
  fee_payer: 'RECIPIENT',
});

function rejectedFields(body: unknown): string[] {
  try {
    manualOrderInput(body);
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    assert.equal(error.code, 'VALIDATION_ERROR');
    return (error.fields ?? []).map((f) => f.field).sort();
  }
  return assert.fail('expected VALIDATION_ERROR');
}

describe('FEAT-SRC-01 manual order', () => {
  it('AC-SRC-01-03: every invalid field is reported together and the address stays as typed', () => {
    const parsed = manualOrderInput(valid());
    assert.equal(parsed.recipient.phone, '0901234567');
    assert.equal(parsed.address.line1, ' 12 Lê Lợi ');
    assert.deepEqual(parsed.parcel, {
      weight_gram: 500,
      length_cm: null,
      width_cm: null,
      height_cm: null,
      declared_value_vnd: 250000,
    });
    const body = {
      ...valid(),
      recipient: { name: 'A' },
      expected_cod_vnd: 1000.5,
      items: [{ name: 'Áo', quantity: 0 }],
      parcels: [{ weight_gram: 500, length_cm: 10, declared_value_vnd: -1 }],
      fee_payer: 'BANK',
      channel: 'web',
      source: 'zalo',
    };
    assert.deepEqual(rejectedFields(body), [
      'body.channel',
      'body.source',
      'expected_cod_vnd',
      'fee_payer',
      'items[0].quantity',
      'parcels[0]',
      'parcels[0].declared_value_vnd',
      'recipient.phone',
    ]);
    assert.deepEqual(rejectedFields({ ...valid(), parcels: [] }), [
      'parcels',
      'parcels[0]',
      'parcels[0].declared_value_vnd',
      'parcels[0].weight_gram',
    ]);
  });

  it('AC-SRC-01-06: readers without pii:unmask get a masked phone and address line', () => {
    const row = {
      id: 'o1',
      source_type: 'manual',
      order_code: 'MAN-0001',
      warehouse_id: 'w1',
      branch_id: null,
      recipient_name: 'Nguyễn Văn A',
      recipient_phone: '0901234567',
      recipient_address: '12 Lê Lợi',
      recipient_province: 'Hồ Chí Minh',
      recipient_district: 'Quận 1',
      recipient_ward: 'Bến Nghé',
      declared_weight_g: 500,
      dimensions: { length: 10, width: 20, height: 30 },
      item_value: 250000n,
      cod_amount: 300000n,
      fee_payer: 'RECIPIENT',
      note: null,
      created_by: 'u1',
      created_at: new Date('2026-12-02T10:00:00.000Z'),
      items: [{ line_no: 1, name: 'Áo thun', sku: null, quantity: 2 } as OrderItem],
    } as unknown as Order & { items: OrderItem[] };
    const masked = orderView(row, false);
    assert.equal(masked.recipient.phone, '090****567');
    assert.equal(masked.address.line1, '***');
    assert.equal(masked.pii_masked, true);
    const full = orderView(row, true);
    assert.deepEqual(
      [full.recipient.phone, full.address.line1, full.expected_cod_vnd, full.parcels[0].height_cm],
      ['0901234567', '12 Lê Lợi', 300000, 30]
    );
    assert.equal(JSON.stringify(masked).includes('0901234567'), false);
  });

  it('AC-SRC-01-05: an empty or partial scope never reaches an order', () => {
    const empty = { all: false, ids: [] };
    const none = { tenantWide: false, branches: empty, warehouses: empty };
    const w1 = { tenantWide: false, branches: empty, warehouses: { all: false, ids: [W1] } };
    assert.equal(orderInScope(none, { branch_id: null, warehouse_id: W1 }), false);
    assert.equal(orderInScope(w1, { branch_id: null, warehouse_id: W1 }), true);
    assert.equal(orderInScope(w1, { branch_id: B1, warehouse_id: W1 }), false);
    assert.equal(orderInScope(w1, { branch_id: null, warehouse_id: null }), false);
    assert.equal(orderInScope(w1, { branch_id: null, warehouse_id: '' }), false);
    const wide = { tenantWide: true, branches: empty, warehouses: empty };
    assert.equal(orderInScope(wide, { branch_id: null, warehouse_id: W2 }), true);
    assert.equal(orderWritable(wide, { branch_id: null, warehouse_id: W2 }), false);
  });

  it('AC-SRC-01-05: scope is decided on resolved rows, by id or by code', async () => {
    // Warehouse A's code equals warehouse B's id: a grant naming A's id must never reach B.
    const warehouses = [
      { id: W1, code: 'WH-HCM' },
      { id: W2, code: W3 },
      { id: W3, code: 'WH-HN' },
    ];
    const pick = (rows: typeof warehouses) => async () => rows;
    const db = {
      user: {
        findFirst: async () => ({ store_scopes: ['HCM-Q3'], warehouse_scopes: ['WH-HCM', W2] }),
      },
      warehouse: { findMany: pick(warehouses) },
      branch: { findMany: async () => [{ id: B1, code: 'HCM-Q3' }] },
    } as unknown as Parameters<typeof orderScopes>[0];
    const actor = { userId: 'u1', merchantId: 'm1' } as ActorContext;
    const scopes = await orderScopes(db, actor, new Set());
    assert.deepEqual(scopes.warehouses, { all: false, ids: [W1, W2] });
    assert.equal(orderWritable(scopes, { branch_id: B1, warehouse_id: W1 }), true);
    assert.equal(orderWritable(scopes, { branch_id: null, warehouse_id: W3 }), false);
    const stored = (warehouse_id: string) =>
      orderOrigin(db, 'm1', { branch_id: 'HCM-Q3', warehouse_id });
    assert.equal(orderInScope(scopes, await stored('WH-HCM')), true);
    assert.equal(orderInScope(scopes, await stored(W3)), false);
    assert.equal(orderInScope(scopes, await stored('WH-OTHER')), false);
  });
});

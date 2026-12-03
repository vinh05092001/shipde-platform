import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { orderListQuery } from './order-list-input';
import { listScopeWhere } from './order-list-scope';
import type { OrderScopes } from './order-scope';
import { orderSummary } from './order-view';

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const W2 = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const W3 = '1d8f6e5b-4c3d-4e2f-9a0b-2c3d4e5f6071';
const NONE = { all: false, ids: [] };

function rejected(raw: Record<string, unknown>): string[] {
  try {
    orderListQuery(raw);
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    assert.equal(error.code, 'VALIDATION_ERROR');
    assert.equal(JSON.stringify(error.getResponse()).includes('SECRET'), false);
    return (error.fields ?? []).map((f) => f.field).sort();
  }
  return assert.fail('expected VALIDATION_ERROR');
}

/** A shop's warehouses; findMany answers `id IN (...)` like the database would. */
function shop(warehouses: { id: string; code: string }[]) {
  const findMany = async (args: { where: { id: { in: string[] } } }) =>
    warehouses.filter((row) => args.where.id.in.includes(row.id));
  return { warehouse: { findMany }, branch: { findMany: async () => [] } } as unknown as Parameters<
    typeof listScopeWhere
  >[0];
}

describe('FEAT-SRC-01 A2 order list', () => {
  it('AC-SRC-01-08: filters parse to exact code, both phone forms and Vietnam calendar days', () => {
    assert.deepEqual(orderListQuery({}), { page: 1, page_size: 50 });
    const query = orderListQuery({
      page: '3',
      page_size: '200',
      source_order_code: 'MAN-0001',
      recipient_phone: '+84 901.234-567',
      recipient_name: ' Nguyễn ',
      created_from: '2026-12-01',
      created_to: '2026-12-01',
    });
    assert.deepEqual(query, {
      page: 3,
      page_size: 200,
      source_order_code: 'MAN-0001',
      recipient_phones: ['0901234567', '+84901234567'],
      recipient_name: 'Nguyễn',
      created_from: new Date('2026-11-30T17:00:00.000Z'),
      created_before: new Date('2026-12-01T17:00:00.000Z'),
    });
  });

  it('AC-SRC-01-08: every bad parameter is reported at once and no value is echoed', () => {
    assert.deepEqual(
      rejected({
        page: '0',
        page_size: '201',
        recipient_phone: ['0901234567', '0901234568'],
        recipient_name: 'SECRET_%',
        created_from: '2026-02-30',
        created_to: '0000-01-01',
        SECRET: '1',
      }),
      [
        'created_from',
        'created_to',
        'page',
        'page_size',
        'query',
        'recipient_name',
        'recipient_phone',
      ]
    );
    assert.deepEqual(rejected({ created_from: '2026-12-02', created_to: '2026-12-01' }), [
      'created_to',
    ]);
  });

  it('AC-SRC-01-08: scope becomes a query predicate; empty scope reads nothing', async () => {
    const empty: OrderScopes = { tenantWide: false, branches: NONE, warehouses: NONE };
    assert.equal(await listScopeWhere(shop([]), 'm1', empty), null);
    assert.deepEqual(await listScopeWhere(shop([]), 'm1', { ...empty, tenantWide: true }), {});
    // W1's code equals W3's id: an order storing that value belongs to W3, never to W1.
    const db = shop([
      { id: W1, code: W3 },
      { id: W2, code: 'WH-HN' },
      { id: W3, code: 'WH-HCM' },
    ]);
    const grant = { ...empty, warehouses: { all: false, ids: [W1, W2] } };
    assert.deepEqual(await listScopeWhere(db, 'm1', grant), {
      AND: [
        { NOT: { branch_id: null, warehouse_id: null } },
        { OR: [{ branch_id: null }, { branch_id: { in: [] } }] },
        { OR: [{ warehouse_id: null }, { warehouse_id: { in: [W1, W2, 'WH-HN'] } }] },
      ],
    });
    const all = await listScopeWhere(db, 'm1', { ...empty, warehouses: { all: true, ids: [] } });
    assert.deepEqual(all, {
      AND: [
        { NOT: { branch_id: null, warehouse_id: null } },
        { OR: [{ branch_id: null }, { branch_id: { in: [] } }] },
      ],
    });
  });

  it('AC-SRC-01-08: list rows mask the phone and never carry the address line', () => {
    const row = {
      id: 'o1',
      source_type: 'manual',
      order_code: 'MAN-0001',
      warehouse_id: W1,
      branch_id: null,
      recipient_name: 'Nguyễn Văn A',
      recipient_phone: '0901234567',
      recipient_province: 'Hồ Chí Minh',
      recipient_district: 'Quận 1',
      recipient_ward: null,
      cod_amount: 300000n,
      fee_payer: 'SHOP',
      created_at: new Date('2026-12-02T10:00:00.000Z'),
    };
    const masked = orderSummary(row, false);
    assert.equal(masked.recipient.phone, '090****567');
    assert.equal(masked.pii_masked, true);
    assert.equal(JSON.stringify(masked).includes('0901234567'), false);
    assert.equal(orderSummary(row, true).recipient.phone, '0901234567');
    assert.equal(masked.expected_cod_vnd, 300000);
  });
});

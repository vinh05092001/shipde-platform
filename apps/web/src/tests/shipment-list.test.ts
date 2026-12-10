import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  NO_FILTERS,
  decodeShipmentPage,
  filterErrors,
  readShipmentFilters,
  shipmentFilterParams,
  shipmentQuery,
  type ShipmentFilters,
} from '../features/shipment-list/api';
import { draftFilters } from '../features/shipment-list/ShipmentFilterForm';
import { mergeUnique } from '../features/shipment-list/useShipmentList';
import { getNavigation, sectionDestination } from '../components/shell/navigation';

// FEAT-SHP-08 Slice B (AC-SHP-08-06): the query and address mapping and the strict decoder.
const WH = '3b0c2a5e-1111-4222-8333-000000000001';
const item = (n: number, over: Record<string, unknown> = {}) => ({
  id: `6f1c1b1e-1111-4222-8333-${String(n).padStart(12, '0')}`,
  tracking_code: `GHN${n}`,
  carrier_code: 'GHN',
  status: 'IN_TRANSIT',
  order_code: `DH-${n}`,
  recipient_name: 'N*** V*** A***',
  cod_amount: 150000,
  warehouse_id: WH,
  created_at: '2026-12-09T03:04:05.123456Z',
  ...over,
});
const page = (items: unknown[], next: string | null = null, meta: object = {}) => ({
  data: { items, next_cursor: next },
  meta: { correlation_id: 'corr-1', limit: 20, ...meta },
});
const ALL: ShipmentFilters = {
  status: 'DELIVERED',
  carrier: 'VIETTEL_POST',
  createdFrom: '2026-12-01',
  createdTo: '2026-12-09',
  warehouseId: WH,
  q: 'GHN 12',
};

describe('shipment list query and address', () => {
  it('sends the limit, every applied filter under its API name and the cursor', () => {
    assert.equal(shipmentQuery(NO_FILTERS, null).toString(), 'limit=20');
    assert.deepEqual(Object.fromEntries(shipmentQuery(ALL, 'c1')), {
      limit: '20',
      status: 'DELIVERED',
      carrier_code: 'VIETTEL_POST',
      created_from: '2026-12-01',
      created_to: '2026-12-09',
      warehouse_id: WH,
      q: 'GHN 12',
      cursor: 'c1',
    });
  });

  it('round-trips filters through the address and keeps unrelated parameters', () => {
    const params = shipmentFilterParams(ALL, 'period=7d&status=LOST');
    assert.equal(params.get('period'), '7d');
    assert.deepEqual(readShipmentFilters(params.toString()), ALL);
    const cleared = shipmentFilterParams(NO_FILTERS, params.toString());
    assert.equal(cleared.toString(), 'period=7d');
  });

  it('drops malformed address values instead of sending them', () => {
    assert.deepEqual(
      readShipmentFilters(
        'status=SHIPPED&carrier_code=dhl&warehouse_id=abc&q=ab&created_from=2026-02-30&created_to=x'
      ),
      NO_FILTERS
    );
    // A range in the wrong order keeps the start day only; the search is trimmed.
    assert.deepEqual(
      readShipmentFilters(`created_from=2026-12-09&created_to=2026-12-01&q=%20%20abc%20`),
      { ...NO_FILTERS, createdFrom: '2026-12-09', q: 'abc' }
    );
    assert.equal(readShipmentFilters(`warehouse_id=${WH.toUpperCase()}`).warehouseId, WH);
  });

  it('validates filters as the API does (D3)', () => {
    assert.deepEqual(filterErrors(ALL), {});
    assert.deepEqual(Object.keys(filterErrors({ ...NO_FILTERS, q: 'ab' })), ['q']);
    assert.deepEqual(filterErrors({ ...NO_FILTERS, q: 'x'.repeat(64) }), {});
    assert.ok(filterErrors({ ...NO_FILTERS, q: 'x'.repeat(65) }).q);
    assert.ok(filterErrors({ ...NO_FILTERS, q: 'GHN_1' }).q);
    assert.ok(filterErrors({ ...NO_FILTERS, q: '50%off' }).q);
    // Three characters counted as code points, after trimming.
    assert.deepEqual(filterErrors({ ...NO_FILTERS, q: '  Đức  ' }), {});
    assert.equal(
      filterErrors({ ...NO_FILTERS, createdFrom: '2026-12-09', createdTo: '2026-12-01' }).createdTo,
      'Ngày kết thúc phải từ ngày bắt đầu trở đi.'
    );
    assert.equal(
      filterErrors({ ...NO_FILTERS, createdFrom: '0002-12-09' }).createdFrom,
      'Chọn ngày hợp lệ.'
    );
    assert.ok(filterErrors({ ...NO_FILTERS, createdFrom: '2026-13-01' }).createdFrom);
    assert.ok(filterErrors({ ...NO_FILTERS, warehouseId: 'kho-1' }).warehouseId);
  });

  it('reads the form draft with blanks as "any"', () => {
    assert.deepEqual(
      draftFilters({
        status: '',
        carrier: 'GHN',
        createdFrom: '',
        createdTo: '',
        warehouseId: '',
        q: '  abc ',
      }),
      { ...NO_FILTERS, carrier: 'GHN', q: 'abc' }
    );
  });
});

describe('shipment list decoder', () => {
  it('accepts the closed ShipmentListResponse', () => {
    const decoded = decodeShipmentPage(page([item(1), item(2, { warehouse_id: null })], 'c1'));
    assert.equal(decoded?.items.length, 2);
    assert.equal(decoded?.nextCursor, 'c1');
    assert.equal(decoded?.correlationId, 'corr-1');
    assert.deepEqual(decodeShipmentPage(page([])), {
      items: [],
      nextCursor: null,
      correlationId: 'corr-1',
    });
  });

  it('refuses any off-contract answer as a whole, never part of it', () => {
    const bad: unknown[] = [
      null,
      { ...page([item(1)]), success: true },
      { data: { items: [item(1)], next_cursor: null, total: 1 }, meta: page([]).meta },
      page([item(1)], null, { extra: 1 }),
      page([item(1)], null, { limit: 0 }),
      page([item(1)], null, { correlation_id: 'bad id' }),
      page([item(1), item(2)], null, { limit: 1 }),
      page([item(1), item(1)]),
      page([], 'c1'),
      page([item(1)], ''),
      page([item(1, { phone: '0900000000' })]),
      page([item(1, { status: 'SHIPPED' })]),
      page([item(1, { carrier_code: 'DHL' })]),
      page([item(1, { cod_amount: 1.5 })]),
      page([item(1, { cod_amount: -1 })]),
      page([item(1, { cod_amount: '150000' })]),
      page([item(1, { warehouse_id: 'KHO-1' })]),
      page([item(1, { created_at: '2026-02-30T00:00:00Z' })]),
      page([item(1, { tracking_code: '' })]),
      page([item(1, { id: 'x' })]),
      page([item(1), { ...item(2), recipient_name: undefined }]),
    ];
    for (const [i, body] of bad.entries())
      assert.equal(decodeShipmentPage(body), null, `case ${i} must be refused`);
  });

  it('appends pages keeping the first copy of each shipment', () => {
    const [a, b, c] = [item(1), item(2), item(3)] as never[];
    assert.deepEqual(
      mergeUnique([a, b], [b, c]).map((row: { id: string }) => row.id),
      [item(1).id, item(2).id, item(3).id]
    );
  });
});

describe('shipment list navigation', () => {
  it('offers "Quản lý vận đơn" at /shipments only with shipment:track_exceptions', () => {
    const list = (...perms: string[]) =>
      getNavigation(perms).find((target) => target.id === 'shipment-list');
    assert.equal(list('order:view'), undefined);
    assert.equal(list('shipment:print_handover'), undefined);
    const target = list('shipment:track_exceptions');
    assert.equal(target?.label, 'Quản lý vận đơn');
    assert.equal(target?.href, '/shipments');
    assert.equal(target?.group, 'Đơn hàng');
    // The order list keeps its own name; the section index still serves readers without the list.
    assert.equal(
      getNavigation(['order:view']).find((t) => t.id === 'shipments')?.label,
      'Danh sách đơn hàng'
    );
    assert.equal(
      sectionDestination('shipments', getNavigation(['shipment:print_handover'])),
      '/shipments/labels'
    );
  });
});

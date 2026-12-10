import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import {
  decodeShipmentCursor,
  encodeShipmentCursor,
  parseShipmentListQuery,
} from './shipment-list-query';
import { filterWhere, shipmentListItem } from './shipment-list.service';

function fields(run: () => unknown) {
  try {
    run();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const body = err.getResponse() as {
      error: { code: string; fields: { field: string; code: string }[] };
    };
    assert.equal(err.getStatus(), 400);
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    return body.error.fields.map((f) => `${f.field}:${f.code}`);
  }
  assert.fail('expected a 400');
}

test('AC-SHP-08-01 defaults to 20 rows, accepts up to 100 and refuses anything else', () => {
  assert.equal(parseShipmentListQuery({}).limit, 20);
  assert.equal(parseShipmentListQuery({ limit: '100' }).limit, 100);
  assert.deepEqual(
    fields(() => parseShipmentListQuery({ limit: '101' })),
    ['limit:OUT_OF_RANGE']
  );
  assert.deepEqual(
    fields(() => parseShipmentListQuery({ limit: '0' })),
    ['limit:OUT_OF_RANGE']
  );
  assert.deepEqual(
    fields(() => parseShipmentListQuery({ limit: ['5', '5'] })),
    ['limit:INVALID']
  );
});

test('AC-SHP-08-02 filters are validated together and never coerced', () => {
  const ok = parseShipmentListQuery({
    status: 'PICKING',
    carrier_code: 'GHN',
    created_from: '2026-12-01',
    created_to: '2026-12-01',
    warehouse_id: '0B6C2E8A-1111-4222-8333-944455556666'.toLowerCase(),
    q: '  ghn123 ',
  });
  assert.equal(ok.status, 'PICKING');
  assert.equal(ok.q, 'ghn123');
  // A Vietnam day: 2026-12-01T00:00+07:00 up to, not including, the next day.
  assert.equal(ok.from?.toISOString(), '2026-11-30T17:00:00.000Z');
  assert.equal(ok.before?.toISOString(), '2026-12-01T17:00:00.000Z');
  assert.deepEqual(
    fields(() =>
      parseShipmentListQuery({
        status: 'picking',
        carrier_code: 'DHL',
        created_from: '2026-02-30',
        warehouse_id: 'WH-1',
        q: 'ab',
        sort: 'created_at',
      })
    ),
    [
      'sort:UNKNOWN_PARAMETER',
      'status:INVALID',
      'carrier_code:INVALID',
      'warehouse_id:INVALID',
      'q:INVALID',
      'created_from:INVALID',
    ]
  );
  assert.deepEqual(
    fields(() => parseShipmentListQuery({ q: '50%_off' })),
    ['q:INVALID']
  );
  assert.deepEqual(
    fields(() => parseShipmentListQuery({ created_from: '2026-12-02', created_to: '2026-12-01' })),
    ['created_to:INVALID_RANGE']
  );
});

test('AC-SHP-08-02 the search matches the waybill (upper case, no spaces) or the order code', () => {
  const where = filterWhere(parseShipmentListQuery({ q: 'ghn 12a', status: 'DELIVERED' }));
  assert.deepEqual(where, {
    current_status: 'DELIVERED',
    OR: [
      { tracking_code: { contains: 'GHN12A' } },
      { order_code: { contains: 'ghn 12a', mode: 'insensitive' } },
    ],
  });
  assert.deepEqual(filterWhere(parseShipmentListQuery({})), {});
});

test('AC-SHP-08-01 a cursor continues only its own shop and filters', () => {
  const shop = randomUUID();
  const last = randomUUID();
  const query = parseShipmentListQuery({ status: 'PICKING' });
  const cursor = encodeShipmentCursor(shop, query, last);
  assert.equal(decodeShipmentCursor(shop, { ...query, cursor }), last);
  assert.equal(decodeShipmentCursor(shop, query), null);
  const refused = (shopId: string, q: typeof query) =>
    assert.deepEqual(
      fields(() => decodeShipmentCursor(shopId, q)),
      ['cursor:INVALID_CURSOR']
    );
  refused(randomUUID(), { ...query, cursor });
  refused(shop, { ...parseShipmentListQuery({ status: 'DELIVERED' }), cursor });
  refused(shop, { ...query, cursor: `${cursor}x` });
  refused(shop, { ...query, cursor: Buffer.from('[1,2]').toString('base64url') });
  refused(shop, { ...query, cursor: Buffer.from('not json').toString('base64url') });
});

test('AC-SHP-08-05 the recipient name is masked without pii:unmask', () => {
  const row = {
    id: randomUUID(),
    tracking_code: 'GHN1',
    carrier_code: 'GHN' as const,
    current_status: 'PICKING' as const,
    order_code: 'O-1',
    cod_amount: 125000n,
    branch_id: null,
    warehouse_id: 'WH-CODE',
    created_at: new Date('2026-12-01T00:00:00.000Z'),
    order: { recipient_name: 'Nguyễn Văn An' },
  };
  const masked = shipmentListItem(row, '', false);
  assert.equal(masked.recipient_name, 'N*** V*** A***');
  assert.equal(masked.cod_amount, 125000);
  assert.equal(masked.warehouse_id, null);
  assert.equal(masked.status, 'PICKING');
  const id = randomUUID();
  const clear = shipmentListItem(row, id, true);
  assert.equal(clear.recipient_name, 'Nguyễn Văn An');
  assert.equal(clear.warehouse_id, id);
  assert.equal(clear.created_at, '2026-12-01T00:00:00.000Z');
});

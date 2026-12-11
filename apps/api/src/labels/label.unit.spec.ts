import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { registerTrackingBodyGuard } from '../tracking/tracking-body-guard';
import { rewriteTrackingPath } from '../tracking/tracking-path-guard';
import { labelView, safeVnd } from './label-view';
import {
  failure,
  NOW,
  fixture,
  orderRow,
  senderRow,
  SHIPMENT,
  shipmentRow,
  SHOP,
  WH_A,
  WH_B,
} from './label.unit-support';

test('AC-LBL-01-01 the normalized label carries sender, recipient, barcode and integer COD', async () => {
  const f = fixture();
  const { view, generated_at } = await f.service.read(f.actor, SHIPMENT, 'c1');
  assert.equal(generated_at, NOW.toISOString());
  assert.equal(view.source, 'SHIPDE_NORMALIZED');
  assert.deepEqual(view.barcode, { symbology: 'CODE128', value: 'GHN123ABC' });
  assert.equal(view.sender.name, 'Kho Hà Nội');
  assert.equal(view.sender.province, 'Hà Nội');
  assert.equal(view.recipient.address_line, '12 Lê Lợi');
  assert.equal(view.cod_amount, 250000);
  assert.equal(view.shipment_created_at, '2026-12-03T08:00:00.000Z');
});

test('AC-SHP-02-09 a materialised DRAFT waybill is printable before its first pickup scan', async () => {
  const f = fixture({ status: 'DRAFT' });
  const { view } = await f.service.read(f.actor, SHIPMENT, 'c1');
  assert.equal(view.status, 'DRAFT');
  assert.equal(view.barcode.value, shipmentRow.tracking_code);
});

test('AC-LBL-01-01 the recipient phone is masked unless the reader holds pii:unmask', () => {
  const masked = labelView(shipmentRow, orderRow, senderRow, false).recipient;
  assert.equal(masked.phone, '091****678');
  assert.equal(masked.phone_masked, true);
  const full = labelView(shipmentRow, orderRow, senderRow, true).recipient;
  assert.equal(full.phone, '0912345678');
  assert.equal(full.phone_masked, false);
});

test('AC-LBL-01-02 a missing waybill or a cancellation refuses before any recipient is read', async () => {
  for (const [opts, code] of [
    [{ status: 'DRAFT', trackingCode: '' }, 'NOT_CREATED'],
    [{ status: 'PICKING', trackingCode: ' ' }, 'NOT_CREATED'],
    [{ status: 'CANCELLED', trackingCode: '' }, 'CANCELLED'],
  ] as const) {
    const f = fixture(opts);
    const out = await failure(f.service.read(f.actor, SHIPMENT, 'c1'));
    assert.equal(out.status, 409);
    assert.equal(out.code, 'LABEL_NOT_AVAILABLE');
    assert.deepEqual(
      (out.fields as Array<{ field: string; code: string }>).map((x) => [x.field, x.code]),
      [['status', code]]
    );
    assert.deepEqual(f.reads, []);
  }
});

test('AC-LBL-01-02 the latest event decides: a cancel event voids the label, as /tracking reports', async () => {
  for (const [status, event] of [
    ['PICKING', 'CANCELLED'],
    ['CANCELLED', 'PICKING'],
  ]) {
    const f = fixture({ status, event });
    const out = await failure(f.service.read(f.actor, SHIPMENT, 'c1'));
    assert.equal(out.status, 409);
    assert.deepEqual(
      (out.fields as Array<{ field: string; code: string }>).map((x) => [x.field, x.code]),
      [['status', 'CANCELLED']]
    );
    assert.deepEqual(f.reads, []);
  }
  const moved = fixture({ status: 'PICKING', event: 'IN_TRANSIT' });
  const { view } = await moved.service.read(moved.actor, SHIPMENT, 'c1');
  assert.equal(view.status, 'IN_TRANSIT');
});

test('AC-LBL-01-03 the sender resolves by warehouse code; no warehouse row is a 409', async () => {
  const byCode = fixture({ wh: 'HN-01' });
  assert.equal(
    (await byCode.service.read(byCode.actor, SHIPMENT, 'c1')).view.sender.name,
    'Kho Hà Nội'
  );
  const gone = fixture({ sender: false });
  const out = await failure(gone.service.read(gone.actor, SHIPMENT, 'c1'));
  assert.equal(out.status, 409);
  assert.deepEqual(
    (out.fields as Array<{ field: string; code: string }>).map((x) => [x.field, x.code]),
    [['warehouse_id', 'MISSING_SENDER']]
  );
});

test('AC-LBL-01-04 out-of-scope, unknown and malformed ids are one audited 404', async () => {
  for (const [wh, id] of [
    [WH_B, SHIPMENT],
    [WH_A, WH_B],
    [WH_A, 'not-a-uuid'],
  ]) {
    const f = fixture({ wh });
    assert.equal((await failure(f.service.read(f.actor, id, 'c1'))).status, 404);
    assert.equal(f.audits.length, 1);
    assert.deepEqual(f.reads, []);
    // A client-chosen correlation id that is not a UUID is never stored.
    assert.deepEqual(f.audits[0].data.new_value, {});
  }
  const f = fixture({ wh: WH_B });
  await failure(f.service.read(f.actor, SHIPMENT, SHOP));
  assert.deepEqual(f.audits[0].data.new_value, { correlation_id: SHOP });
});

test('AC-LBL-01-05 a role without shipment:print_handover is refused before any lookup', async () => {
  const f = fixture({ permissions: ['shipment:track_exceptions'] });
  const out = await failure(f.service.read(f.actor, SHIPMENT, 'c1'));
  assert.equal(out.status, 403);
  assert.equal(f.audits.length, 0);
});

test('AC-LBL-01-01 a COD outside the safe integer range fails closed, never rounded', () => {
  assert.equal(safeVnd(0n), 0);
  assert.equal(safeVnd(BigInt(Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER);
  for (const bad of [-1n, BigInt(Number.MAX_SAFE_INTEGER) + 1n]) {
    const original = console.error;
    console.error = () => undefined;
    try {
      assert.throws(
        () => safeVnd(bad),
        (err: unknown) =>
          err instanceof CanonicalApiException && err.getStatus() === 500 && !err.retryable
      );
    } finally {
      console.error = original;
    }
  }
});

test('AC-LBL-01-05 the label route shares the undecodable-id rewrite and the no-body guard', () => {
  assert.equal(
    rewriteTrackingPath('/api/v1/shipments/%FF/label?x=1'),
    '/api/v1/shipments/invalid/label?x=1'
  );
  assert.equal(
    rewriteTrackingPath(`/api/v1/shipments/${SHIPMENT}/label`),
    `/api/v1/shipments/${SHIPMENT}/label`
  );
  let passed = false;
  let status = 0;
  registerTrackingBodyGuard({
    use: (fn: (req: unknown, res: unknown, next: () => void) => void) =>
      fn(
        {
          method: 'GET',
          url: `/api/v1/shipments/${SHIPMENT}/label`,
          headers: { 'content-length': '2' },
          resume: () => undefined,
        },
        { writeHead: (s: number) => (status = s), end: () => undefined },
        () => (passed = true)
      ),
  });
  assert.equal(passed, false);
  assert.equal(status, 400);
});

test('AC-LBL-03-06 a voided current waybill has no label, by its void reason; no recipient is read', async () => {
  for (const [reason, code] of [
    ['CARRIER_SWITCHED', 'CARRIER_SWITCHED'],
    ['SHIPMENT_CANCELLED', 'CANCELLED'],
    ['SOMETHING_NEW', 'CANCELLED'],
  ]) {
    const voids = [{ carrier_code: 'GHN', tracking_code: 'GHN123ABC', reason }];
    const f = fixture({ status: 'DRAFT', voids });
    const out = await failure(f.service.read(f.actor, SHIPMENT, 'c1'));
    assert.equal(out.status, 409, reason);
    assert.equal(out.code, 'LABEL_NOT_AVAILABLE');
    assert.deepEqual(
      (out.fields as Array<{ field: string; code: string }>).map((x) => [x.field, x.code]),
      [['status', code]]
    );
    assert.deepEqual(f.reads, []);
  }
});

test('AC-LBL-03-06 a void of an earlier waybill leaves the current waybill printable', async () => {
  const voids = [{ carrier_code: 'GHTK', tracking_code: 'GHN123ABC', reason: 'CARRIER_SWITCHED' }];
  const f = fixture({ voids });
  const { view } = await f.service.read(f.actor, SHIPMENT, 'c1');
  assert.equal(view.tracking_code, 'GHN123ABC');
});

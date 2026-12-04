import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { registerTrackingBodyGuard } from '../tracking/tracking-body-guard';
import { rewriteTrackingPath } from '../tracking/tracking-path-guard';
import { LabelService } from './label.service';
import { labelView, safeVnd, type LabelShipmentRow } from './label-view';

const SHOP = '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a';
const USER = '1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b';
const SHIPMENT = '1c1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c';
const ORDER = '1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f';
const WH_A = '1d1d1d1d-1d1d-4d1d-8d1d-1d1d1d1d1d1d';
const WH_B = '1e1e1e1e-1e1e-4e1e-8e1e-1e1e1e1e1e1e';
const NOW = new Date('2026-12-03T10:00:00Z');

const shipmentRow: LabelShipmentRow = {
  id: SHIPMENT,
  order_id: ORDER,
  order_code: 'DH-001',
  carrier_code: 'GHN',
  tracking_code: 'GHN123ABC',
  current_status: 'PICKING',
  declared_weight_g: 500,
  cod_amount: 250000n,
  created_at: new Date('2026-12-03T08:00:00Z'),
};
const orderRow = {
  recipient_name: 'Nguyễn Văn A',
  recipient_phone: '0912345678',
  recipient_address: '12 Lê Lợi',
  recipient_ward: 'Bến Nghé',
  recipient_district: 'Quận 1',
  recipient_province: 'Hồ Chí Minh',
};
const senderRow = {
  name: 'Kho Hà Nội',
  contact_name: 'Chị B',
  contact_phone: '0987654321',
  address_line: '1 Phố Huế',
  ward: null,
  district: 'Hai Bà Trưng',
  city: 'Hà Nội',
};

type Opts = {
  wh?: string | null;
  status?: string;
  event?: string;
  permissions?: string[];
  sender?: boolean;
  voids?: Array<{ carrier_code: string; tracking_code: string; reason: string }>;
};

/** A one-shop database: a WAREHOUSE user granted WH_A, one shipment stored at `wh`. */
function fixture(opts: Opts = {}) {
  const wh = opts.wh === undefined ? WH_A : opts.wh;
  const permissions = opts.permissions ?? ['shipment:print_handover'];
  const audits: Array<{ data: { entity_id: string; new_value: unknown } }> = [];
  const reads: string[] = [];
  const userRow = {
    role: 'WAREHOUSE',
    custom_role_id: null,
    merchant_id: SHOP,
    status: 'active',
    store_scopes: ['*'],
    warehouse_scopes: [WH_A],
  };
  const userLookup = async ({ where }: { where: { merchant_id?: string } }) =>
    where.merchant_id === SHOP ? userRow : null;
  const rows = [
    { id: WH_A, code: 'HN-01' },
    { id: WH_B, code: 'HCM-01' },
  ];
  const findMany = async ({
    where,
  }: {
    where: { OR: Array<{ id?: { in: string[] }; code?: { in: string[] } }> };
  }) =>
    rows.filter((row) =>
      where.OR.some((c) => c.id?.in.includes(row.id) || c.code?.in.includes(row.code))
    );
  const tx = {
    deviceSession: { findFirst: async () => ({ id: 's1' }) },
    user: { findUnique: userLookup, findFirst: userLookup },
    warehouse: {
      findMany,
      findFirst: async ({ where }: { where: { id: string; merchant_id: string } }) => {
        reads.push('warehouse');
        return opts.sender !== false && where.id === WH_A && where.merchant_id === SHOP
          ? senderRow
          : null;
      },
    },
    branch: { findMany },
    shipment: {
      findFirst: async ({ where }: { where: { id: string; merchant_id: string } }) =>
        where.id === SHIPMENT && where.merchant_id === SHOP
          ? {
              ...shipmentRow,
              current_status: opts.status ?? 'PICKING',
              branch_id: null,
              warehouse_id: wh,
            }
          : null,
    },
    shipmentEvent: {
      findFirst: async ({ where }: { where: { shipment_id: string } }) =>
        opts.event && where.shipment_id === SHIPMENT
          ? {
              id: 'e1',
              raw_status: 'x',
              normalized_status: opts.event,
              occurred_at: NOW,
              received_at: NOW,
              source: 'WEBHOOK',
            }
          : null,
    },
    shipmentLabelVoid: {
      findMany: async ({ where }: { where: { merchant_id: string; shipment_id: string } }) =>
        where.merchant_id === SHOP && where.shipment_id === SHIPMENT ? (opts.voids ?? []) : [],
    },
    order: {
      findFirst: async ({ where }: { where: { id: string; merchant_id: string } }) => {
        reads.push('order');
        return where.id === ORDER && where.merchant_id === SHOP ? orderRow : null;
      },
    },
    $queryRaw: async () => [{ now: NOW }],
  };
  const db = {
    extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) },
    auditLog: { create: async (args: never) => void audits.push(args) },
  };
  const rbac = { getActorPermissions: async () => permissions };
  const service = new LabelService(db as never, rbac as never);
  const actor = { userId: USER, merchantId: SHOP, role: 'WAREHOUSE', sessionId: 's1' };
  return { service, actor, audits, reads };
}

async function failure(run: Promise<unknown>) {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const body = err.getResponse() as { error: { code: string; fields?: unknown[] } };
    return { status: err.getStatus(), code: body.error.code, fields: body.error.fields };
  }
  return { status: 200 };
}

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

test('AC-LBL-01-01 the recipient phone is masked unless the reader holds pii:unmask', () => {
  const masked = labelView(shipmentRow, orderRow, senderRow, false).recipient;
  assert.equal(masked.phone, '091****678');
  assert.equal(masked.phone_masked, true);
  const full = labelView(shipmentRow, orderRow, senderRow, true).recipient;
  assert.equal(full.phone, '0912345678');
  assert.equal(full.phone_masked, false);
});

test('AC-LBL-01-02 a DRAFT or CANCELLED shipment has no label and no recipient is read', async () => {
  for (const [status, code] of [
    ['DRAFT', 'NOT_CREATED'],
    ['CANCELLED', 'CANCELLED'],
  ]) {
    const f = fixture({ status });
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
    const f = fixture({ voids });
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

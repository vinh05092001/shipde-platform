import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { rewriteConditionPath } from './return-condition-path-guard';
import { ReturnScansController } from './return-scans.controller';
import { ReturnScansService } from './return-scans.service';

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const W2 = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const R1 = '7d1e2f3a-4b5c-4d6e-8f70-8192a3b4c5d6';
const R2 = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const R3 = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';
const CID = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c';
const USER = '9b2d3c4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const KEY = 'scan-0001-offline-queue';
const actor = { userId: USER, merchantId: 'm1', role: 'WAREHOUSE' } as ActorContext;

type Row = Record<string, any>;
const matches = (row: Row, where: Row) =>
  Object.entries(where).every(([k, v]) =>
    v === null ? row[k] == null : v?.not === null ? row[k] != null : row[k] === v
  );

/** An in-memory shop with one returning parcel per warehouse and one of another shop. */
function shop() {
  const shipments: Row[] = [
    { id: 's1', merchant_id: 'm1', tracking_code: 'GHN123', warehouse_id: W1 },
    { id: 's2', merchant_id: 'm2', tracking_code: 'GHN999', warehouse_id: W1 },
    { id: 's3', merchant_id: 'm1', tracking_code: 'GHN777', warehouse_id: W2 },
  ].map((s) => ({
    ...s,
    order_id: `o-${s.id}`,
    carrier_code: 'GHN',
    current_status: 'RETURNING',
    branch_id: null,
  }));
  const records: Row[] = [];
  const audits: Row[] = [];
  const withShipment = (r: Row | undefined, select: Row) =>
    r && (select.shipment ? { ...r, shipment: shipments.find((s) => s.id === r.shipment_id) } : r);
  const tx = {
    user: { findFirst: async () => ({ store_scopes: [], warehouse_scopes: [W1] }) },
    warehouse: {
      findMany: async () => [
        { id: W1, code: 'WH-1' },
        { id: W2, code: 'WH-2' },
      ],
    },
    branch: { findMany: async () => [] },
    shipment: {
      findFirst: async ({ where }: Row) => shipments.find((s) => matches(s, where)) ?? null,
    },
    returnRecord: {
      findFirst: async ({ where, select }: Row) =>
        withShipment(
          records.find((r) => matches(r, where)),
          select
        ) ?? null,
      create: async ({ data }: Row) => {
        const row = { id: `r${records.length + 1}`, ...data };
        records.push(row);
        return row;
      },
      updateMany: async () => ({ count: 0 }),
    },
    auditLog: { create: async ({ data }: Row) => audits.push(data) },
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  return { records, audits, db: db as unknown as PrismaService };
}

function rbacWith(permissions = ['shipment:receive_return']) {
  return {
    lockAndAuthorizeActor: async () => ({ actorSnapshot: actor, permSet: new Set(permissions) }),
  } as unknown as RbacService;
}

async function failure(run: Promise<unknown>) {
  try {
    await run;
  } catch (e) {
    assert.ok(e instanceof CanonicalApiException);
    return [e.getStatus(), e.code];
  }
  return assert.fail('expected a canonical error');
}

describe('FEAT-RET-02 A2 device scan time and receipt read', () => {
  it('AC-RET-02-06: the device time is stored beside the server time, replayed, and bound to the key', async () => {
    const s = shop();
    const svc = new ReturnScansService(s.db, rbacWith());
    const device = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const before = Date.now();
    const first = await svc.scan(
      actor,
      { waybill: 'GHN123', device_scanned_at: device.toISOString() },
      KEY,
      CID
    );
    assert.equal(first.data.device_scanned_at, device.toISOString());
    // The server time of record is never taken from the device.
    assert.ok(Date.parse(first.data.received_at) >= before);
    assert.equal(s.records[0].device_scanned_at.toISOString(), device.toISOString());
    const replay = await svc.scan(
      actor,
      { waybill: 'GHN123', device_scanned_at: device.toISOString() },
      KEY,
      CID
    );
    assert.deepEqual(replay.data, first.data);
    const later = new Date(device.getTime() + 60 * 1000).toISOString();
    assert.deepEqual(
      await failure(svc.scan(actor, { waybill: 'GHN123', device_scanned_at: later }, KEY, CID)),
      [409, 'IDEMPOTENCY_CONFLICT']
    );
    assert.equal(s.records.length, 1);
    // A scan without a device time shows null.
    const other = shop();
    const none = await new ReturnScansService(other.db, rbacWith()).scan(
      actor,
      { waybill: 'GHN123' },
      KEY,
      CID
    );
    assert.equal(none.data.device_scanned_at, null);
    assert.equal(other.records[0].device_scanned_at, null);
  });

  it('AC-RET-02-08: one receipt of the shop by id, readable in scope, every refusal the same 404', async () => {
    const s = shop();
    const received_at = new Date('2026-12-04T09:00:00Z');
    const device = new Date('2026-12-04T08:58:00Z');
    s.records.push(
      { id: R1, merchant_id: 'm1', shipment_id: 's1', received_at, received_by: USER },
      { id: R2, merchant_id: 'm2', shipment_id: 's2', received_at, received_by: USER },
      { id: R3, merchant_id: 'm1', shipment_id: 's3', received_at, received_by: USER },
      { id: W2, merchant_id: 'm1', shipment_id: 's1', received_at: null }
    );
    s.records[0].device_scanned_at = device;
    const svc = (rbac = rbacWith()) => new ReturnScansService(s.db, rbac);
    const out = await svc().read(actor, R1.toUpperCase(), CID);
    assert.deepEqual(out, {
      data: {
        id: R1,
        shipment_id: 's1',
        order_id: 'o-s1',
        waybill: 'GHN123',
        carrier_code: 'GHN',
        status: 'SCANNED',
        received_at: received_at.toISOString(),
        received_by: USER,
        device_scanned_at: device.toISOString(),
      },
      meta: { correlation_id: CID },
    });
    // Another shop's receipt, an ungranted warehouse, an unscanned record, unknown and malformed ids.
    for (const id of [R2, R3, W2, CID, 'invalid', "' or 1=1"])
      assert.deepEqual(await failure(svc().read(actor, id, CID)), [404, 'RESOURCE_NOT_FOUND'], id);
    // Tenant-wide search reads the receipt of an ungranted warehouse; it never received it.
    const wide = rbacWith(['shipment:receive_return', 'search:tenant_wide']);
    assert.equal((await svc(wide).read(actor, R3, CID)).data.waybill, 'GHN777');
    assert.deepEqual(await failure(svc(rbacWith(['order:view'])).read(actor, R1, CID)), [
      403,
      'FORBIDDEN',
    ]);
    assert.equal(s.audits.length, 0);
  });

  it('AC-RET-02-08: the route checks the shop first, answers 200 no-store, and survives a bad segment', async () => {
    const s = shop();
    s.records.push({
      id: R1,
      merchant_id: 'm1',
      shipment_id: 's1',
      received_at: new Date(),
      received_by: USER,
    });
    const rbac = rbacWith();
    const controller = new ReturnScansController(rbac, new ReturnScansService(s.db, rbac));
    const sent: Row = { headers: {} };
    const res = {
      headersSent: false,
      statusCode: 0,
      setHeader: (name: string, value: string) => (sent.headers[name] = value),
      end(text: string) {
        sent.status = this.statusCode;
        sent.body = JSON.parse(text);
      },
    };
    const req = (merchantId?: string) =>
      ({ headers: {}, merchantId, actorContext: actor, correlationId: CID }) as any;
    assert.deepEqual(await failure(controller.receipt(req(), res as any, R1)), [403, 'FORBIDDEN']);
    await controller.receipt(req('m1'), res as any, R1);
    assert.equal(sent.status, 200);
    assert.equal(sent.body.data.id, R1);
    assert.equal(sent.headers['Cache-Control'], 'private, no-store');
    // An undecodable id becomes a fixed unknown one, so it is the canonical 404 after the guards.
    assert.equal(
      rewriteConditionPath('/api/v1/returns/scans/%FF'),
      '/api/v1/returns/scans/invalid'
    );
    assert.equal(
      rewriteConditionPath('/api/v1/returns/scans/%E0%A4/?x=1'),
      '/api/v1/returns/scans/invalid/?x=1'
    );
    assert.equal(
      rewriteConditionPath(`/api/v1/returns/scans/${R1}`),
      `/api/v1/returns/scans/${R1}`
    );
    assert.equal(rewriteConditionPath('/api/v1/returns/scans'), '/api/v1/returns/scans');
  });
});

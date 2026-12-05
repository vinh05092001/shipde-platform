import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { scanInput } from './return-scan-input';
import { ReturnScansService } from './return-scans.service';

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const W2 = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const CID = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c';
const USER = '9b2d3c4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const KEY = 'scan-0001-offline-queue';
const actor = { userId: USER, merchantId: 'm1', role: 'WAREHOUSE' } as ActorContext;

type Row = Record<string, any>;
const matches = (row: Row, where: Row) =>
  Object.entries(where).every(([k, v]) => (v === null ? row[k] == null : row[k] === v));

/** An in-memory shop: shipments, return records and audit rows, with the unique keys enforced. */
function shop(status = 'RETURNING', warehouse_id: string | null = W1) {
  const shipments: Row[] = [
    { id: 's1', merchant_id: 'm1', order_id: 'o1', tracking_code: 'GHN123', carrier_code: 'GHN' },
    { id: 's2', merchant_id: 'm2', order_id: 'o2', tracking_code: 'GHN999', carrier_code: 'GHN' },
  ].map((s) => ({ ...s, current_status: status, branch_id: null, warehouse_id }));
  const records: Row[] = [];
  const audits: Row[] = [];
  const unique = (data: Row) => {
    const taken = records.some(
      (r) =>
        r.shipment_id === data.shipment_id ||
        (data.receipt_idempotency_key &&
          r.merchant_id === data.merchant_id &&
          r.receipt_idempotency_key === data.receipt_idempotency_key)
    );
    if (taken)
      throw new Prisma.PrismaClientKnownRequestError('unique', {
        code: 'P2002',
        clientVersion: 'x',
      });
  };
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
      findFirst: async ({ where }: Row) => records.find((r) => matches(r, where)) ?? null,
      create: async ({ data }: Row) => {
        unique(data);
        const row = { id: `r${records.length + 1}`, ...data };
        records.push(row);
        return row;
      },
      updateMany: async ({ where, data }: Row) => {
        const hit = records.filter((r) => matches(r, where));
        hit.forEach((r) => Object.assign(r, data));
        return { count: hit.length };
      },
    },
    auditLog: { create: async ({ data }: Row) => audits.push(data) },
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  return { shipments, records, audits, tx, db: db as unknown as PrismaService };
}

function rbacWith(permissions = ['shipment:receive_return'], role = 'WAREHOUSE') {
  return {
    lockAndAuthorizeActor: async () => ({
      actorSnapshot: { ...actor, role },
      permSet: new Set(permissions),
    }),
  } as unknown as RbacService;
}

async function code(run: Promise<unknown>) {
  try {
    await run;
  } catch (e) {
    assert.ok(e instanceof CanonicalApiException);
    return [e.getStatus(), e.code, (e.getResponse() as Row).error.receipt_id];
  }
  return assert.fail('expected a canonical error');
}

describe('FEAT-RET-02 return scan receipt', () => {
  it('AC-RET-02-01: a scan of a returning parcel records one receipt with server time and actor', async () => {
    const s = shop();
    const out = await new ReturnScansService(s.db, rbacWith()).scan(
      actor,
      { waybill: 'ghn123' },
      KEY,
      CID
    );
    assert.equal(s.records.length, 1);
    assert.deepEqual(
      { ...out.data, received_at: typeof out.data.received_at },
      {
        id: 'r1',
        shipment_id: 's1',
        order_id: 'o1',
        waybill: 'GHN123',
        carrier_code: 'GHN',
        status: 'SCANNED',
        received_at: 'string',
        received_by: USER,
        device_scanned_at: null,
      }
    );
    assert.equal(s.records[0].receipt_idempotency_key, KEY);
    assert.match(s.records[0].receipt_request_hash, /^[0-9a-f]{64}$/);
    assert.deepEqual(s.audits[0].new_value, { shipment_id: 's1', correlation_id: CID });
    // A non-UUID client correlation id never reaches the audit row.
    const other = shop();
    await new ReturnScansService(other.db, rbacWith()).scan(
      actor,
      { waybill: 'GHN123' },
      KEY,
      '0901234567'
    );
    assert.deepEqual(other.audits[0].new_value, { shipment_id: 's1' });
  });

  it('AC-RET-02-02: a second scan never creates a second receipt; the same scan key replays', async () => {
    const s = shop();
    const svc = new ReturnScansService(s.db, rbacWith());
    const first = await svc.scan(actor, { waybill: 'GHN123' }, KEY, CID);
    const replay = await svc.scan(actor, { waybill: 'ghn123' }, KEY, CID);
    assert.deepEqual(replay.data, first.data);
    assert.deepEqual(await code(svc.scan(actor, { waybill: 'GHN123' }, `${KEY}-2`, CID)), [
      409,
      'RETURN_ALREADY_RECEIVED',
      'r1',
    ]);
    s.shipments.push({ ...s.shipments[0], id: 's3', tracking_code: 'GHN456' });
    assert.deepEqual(await code(svc.scan(actor, { waybill: 'GHN456' }, KEY, CID)), [
      409,
      'IDEMPOTENCY_CONFLICT',
      undefined,
    ]);
    assert.equal(s.records.length, 1);
    assert.equal(s.audits.length, 1);
  });

  it('AC-RET-02-02: a concurrent scan that commits first makes the retry refuse, not duplicate', async () => {
    const s = shop();
    const create = s.tx.returnRecord.create;
    let raced = false;
    s.tx.returnRecord.create = async (args: Row) => {
      if (!raced) {
        raced = true;
        // Another device's scan of the same parcel commits between this snapshot's read and write.
        s.records.push({ id: 'r9', merchant_id: 'm1', shipment_id: 's1', received_at: new Date() });
      }
      return create(args);
    };
    const svc = new ReturnScansService(s.db, rbacWith());
    assert.deepEqual(await code(svc.scan(actor, { waybill: 'GHN123' }, KEY, CID)), [
      409,
      'RETURN_ALREADY_RECEIVED',
      'r9',
    ]);
    assert.equal(s.records.length, 1);
  });

  it('AC-RET-02-03: ownership, scope and return state are checked before anything is written', async () => {
    const svc = (s = shop(), rbac = rbacWith()) => new ReturnScansService(s.db, rbac);
    const scan = (service: ReturnScansService, waybill: string) =>
      code(service.scan(actor, { waybill }, KEY, CID));
    // Another shop's waybill and an unknown waybill are the same 404.
    assert.deepEqual(await scan(svc(), 'GHN999'), [404, 'RESOURCE_NOT_FOUND', undefined]);
    assert.deepEqual(await scan(svc(), 'NOPE'), [404, 'RESOURCE_NOT_FOUND', undefined]);
    // A warehouse the user is not granted: not readable, so the same 404.
    assert.deepEqual(await scan(svc(shop('RETURNING', W2)), 'GHN123'), [
      404,
      'RESOURCE_NOT_FOUND',
      undefined,
    ]);
    // Tenant-wide search reads the parcel but does not grant receiving it.
    const wide = rbacWith(['shipment:receive_return', 'search:tenant_wide']);
    assert.deepEqual(await scan(svc(shop('RETURNING', W2), wide), 'GHN123'), [
      403,
      'SCOPE_FORBIDDEN',
      undefined,
    ]);
    assert.deepEqual(await scan(svc(shop('IN_TRANSIT')), 'GHN123'), [
      409,
      'RETURN_NOT_EXPECTED',
      undefined,
    ]);
    assert.deepEqual(await scan(svc(shop(), rbacWith(['order:view'])), 'GHN123'), [
      403,
      'FORBIDDEN',
      undefined,
    ]);
    const s = shop('RETURNED');
    s.records.push({ id: 'r5', merchant_id: 'm1', shipment_id: 's1', received_at: null });
    const out = await svc(s).scan(actor, { waybill: 'GHN123' }, KEY, CID);
    assert.equal(out.data.id, 'r5');
    assert.equal(s.records.length, 1);
  });

  it('AC-RET-02-04: strict body and scan key, no value echoed', async () => {
    const fields = (body: unknown) => {
      try {
        scanInput(body);
      } catch (e) {
        return ((e as CanonicalApiException).fields ?? []).map((f) => f.field).sort();
      }
      return [];
    };
    assert.deepEqual(fields({ waybill: 'GHN 123', extra: 1 }), ['extra', 'waybill']);
    assert.deepEqual(fields({ waybill: 12 }), ['waybill']);
    assert.deepEqual(fields([]), ['body']);
    assert.deepEqual(fields({ waybill: 'Đ1' }), ['waybill']);
    await assert.rejects(
      new ReturnScansService(shop().db, rbacWith()).scan(
        actor,
        { waybill: 'GHN123' },
        'short',
        CID
      ),
      (e: unknown) =>
        e instanceof CanonicalApiException && e.fields?.[0].field === 'Idempotency-Key'
    );
  });
});

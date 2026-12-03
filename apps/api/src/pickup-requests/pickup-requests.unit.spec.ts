import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { parsePickupBody, rewritePickupPath } from './pickup-request-http';
import { assertBookable, pickupInput, pickupWindow } from './pickup-request-input';
import { PickupRequestsService } from './pickup-requests.service';

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const W2 = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const ACC1 = '1a2b3c4d-1a2b-4c3d-8e9f-0a1b2c3d4e01';
const ACC2 = '1a2b3c4d-1a2b-4c3d-8e9f-0a1b2c3d4e02';
const S1 = '9b2d3c4e-1a2b-4c3d-8e9f-0a1b2c3d4e51';
const S2 = '9b2d3c4e-1a2b-4c3d-8e9f-0a1b2c3d4e52';
const CID = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c';
const KEY = 'pickup-key-0000000001';
/** 2026-12-03 09:30 in Vietnam. */
const NOW = new Date('2026-12-03T02:30:00Z');

function failure(run: () => unknown): CanonicalApiException {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    return error;
  }
  return assert.fail('expected a canonical error');
}

async function rejection(run: () => Promise<unknown>): Promise<CanonicalApiException> {
  try {
    await run();
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException, String(error));
    return error;
  }
  return assert.fail('expected a canonical error');
}

const fieldsOf = (e: CanonicalApiException) => (e.fields ?? []).map((f) => `${f.field}:${f.code}`);

type Shipment = { id: string; account: string; warehouse: string; status?: string };

/** A shop where the actor holds warehouse W1 only and the given shipments exist. */
function serviceWith(shipments: Shipment[], open: string[] = [], tenantWide = false) {
  const created: unknown[] = [];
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
      findMany: async ({ where }: { where: { id: { in: string[] } } }) =>
        shipments
          .filter((s) => where.id.in.includes(s.id))
          .map((s) => ({
            id: s.id,
            carrier_account_id: s.account,
            carrier_code: 'GHN',
            current_status: s.status ?? 'DRAFT',
            branch_id: null,
            warehouse_id: s.warehouse,
          })),
    },
    pickupRequest: {
      // The key lookup finds nothing; the read-back returns the row just created.
      findFirst: async ({ where }: { where: { id?: string } }) => {
        const data = (created[0] as { data?: Record<string, unknown> } | undefined)?.data;
        if (where.id !== 'p1' || !data) return null;
        const items = shipments.map((s) => ({ shipment_id: s.id }));
        return { ...data, id: 'p1', created_at: NOW, items };
      },
      create: async (args: unknown) => (created.push(args), { id: 'p1' }),
    },
    pickupRequestItem: {
      findMany: async () => open.map((shipment_id) => ({ shipment_id })),
      createMany: async () => ({ count: 1 }),
    },
    auditLog: { create: async () => ({}) },
    $queryRaw: async () => [{ now: NOW }],
  };
  const db = { extended: { $transaction: (run: (t: typeof tx) => unknown) => run(tx) } };
  const rbac = {
    lockAndAuthorizeActor: async () => ({
      actorSnapshot: { userId: 'u1', merchantId: 'm1', role: 'WAREHOUSE' },
      permSet: new Set(['shipment:print_handover', ...(tenantWide ? ['search:tenant_wide'] : [])]),
    }),
  } as unknown as RbacService;
  const service = new PickupRequestsService(db as unknown as PrismaService, rbac);
  return { service, created };
}

const actor = { userId: 'u1', merchantId: 'm1', role: 'WAREHOUSE' } as ActorContext;
const body = (ids: string[]) => ({
  shipment_ids: ids,
  pickup_date: '2026-12-03',
  shift: 'AFTERNOON',
});

describe('FEAT-PUP-01 pickup request', () => {
  it('AC-PUP-01-04: every invalid field is reported together; ids are lower-cased', () => {
    const ok = pickupInput({
      shipment_ids: [S1.toUpperCase()],
      pickup_date: '2026-12-04',
      shift: 'MORNING',
    });
    assert.deepEqual(ok.shipment_ids, [S1]);
    const e = failure(() =>
      pickupInput({
        shipment_ids: [S1, 'x', S1.toUpperCase()],
        pickup_date: '2026-02-30',
        shift: 'toString',
        note: 'gọi trước',
      })
    );
    assert.equal(e.code, 'VALIDATION_ERROR');
    assert.deepEqual(fieldsOf(e).sort(), [
      'note:UNKNOWN_FIELD',
      'pickup_date:INVALID',
      'shift:INVALID',
      'shipment_ids[1]:INVALID',
      'shipment_ids[2]:DUPLICATE',
    ]);
    assert.deepEqual(fieldsOf(failure(() => pickupInput({ ...body([]) }))), [
      'shipment_ids:INVALID',
    ]);
  });

  it('AC-PUP-01-01: the shift window is the Vietnam-local hours of the pickup date', () => {
    const w = pickupWindow('2026-12-04', 'MORNING');
    assert.equal(w.window_start.toISOString(), '2026-12-04T01:00:00.000Z');
    assert.equal(w.window_end.toISOString(), '2026-12-04T05:00:00.000Z');
  });

  it('AC-PUP-01-04: dates outside today..today+6 and ended shifts are refused', () => {
    const at = (pickup_date: string, shift: 'MORNING' | 'AFTERNOON' | 'EVENING') =>
      assertBookable({ shipment_ids: [S1], pickup_date, shift }, NOW);
    at('2026-12-03', 'MORNING'); // 12:00 has not passed at 09:30
    at('2026-12-09', 'EVENING');
    assert.deepEqual(fieldsOf(failure(() => at('2026-12-02', 'EVENING'))), [
      'pickup_date:OUT_OF_RANGE',
    ]);
    assert.deepEqual(fieldsOf(failure(() => at('2026-12-10', 'MORNING'))), [
      'pickup_date:OUT_OF_RANGE',
    ]);
    const late = new Date('2026-12-03T05:00:00Z'); // 12:00 in Vietnam
    assert.deepEqual(
      fieldsOf(
        failure(() =>
          assertBookable({ shipment_ids: [S1], pickup_date: '2026-12-03', shift: 'MORNING' }, late)
        )
      ),
      ['shift:WINDOW_PASSED']
    );
  });

  it('AC-PUP-01-07: duplicate JSON keys and undecodable ids are refused', () => {
    assert.throws(() => parsePickupBody(Buffer.from('{"shift":"MORNING","shift":"EVENING"}')));
    assert.deepEqual(parsePickupBody(Buffer.from('{"shift":"MORNING"}')), { shift: 'MORNING' });
    assert.equal(
      rewritePickupPath('/api/v1/pickup-requests/%FF'),
      '/api/v1/pickup-requests/invalid'
    );
    assert.equal(
      rewritePickupPath(`/api/v1/pickup-requests/${S1}`),
      `/api/v1/pickup-requests/${S1}`
    );
  });

  it('AC-PUP-01-02: a batch mixes no carrier account or warehouse', async () => {
    const mixed = serviceWith([
      { id: S1, account: ACC1, warehouse: W1 },
      { id: S2, account: ACC2, warehouse: W1 },
    ]);
    const e = await rejection(() => mixed.service.create(actor, body([S1, S2]), KEY, CID));
    assert.deepEqual(fieldsOf(e), ['shipment_ids:MIXED_CARRIER_ACCOUNT']);
    assert.equal(mixed.created.length, 0);
  });

  it('AC-PUP-01-03: a requested or picked shipment is refused with its index', async () => {
    const { service, created } = serviceWith(
      [
        { id: S1, account: ACC1, warehouse: W1 },
        { id: S2, account: ACC1, warehouse: W1, status: 'PICKING' },
      ],
      [S1]
    );
    const e = await rejection(() => service.create(actor, body([S2, S1]), KEY, CID));
    assert.equal(e.code, 'PICKUP_NOT_ALLOWED');
    assert.deepEqual(fieldsOf(e), [
      'shipment_ids[0]:NOT_AWAITING_PICKUP',
      'shipment_ids[1]:ALREADY_REQUESTED',
    ]);
    assert.equal(created.length, 0);
  });

  it('AC-PUP-01-06: out-of-scope is 404; tenant-wide read without a warehouse grant is 403', async () => {
    const foreign = serviceWith([{ id: S1, account: ACC1, warehouse: W2 }]);
    assert.equal(
      (await rejection(() => foreign.service.create(actor, body([S1]), KEY, CID))).code,
      'RESOURCE_NOT_FOUND'
    );
    const missing = serviceWith([]);
    assert.equal(
      (await rejection(() => missing.service.create(actor, body([S1]), KEY, CID))).code,
      'RESOURCE_NOT_FOUND'
    );
    const readOnly = serviceWith([{ id: S1, account: ACC1, warehouse: W2 }], [], true);
    assert.equal(
      (await rejection(() => readOnly.service.create(actor, body([S1]), KEY, CID))).code,
      'SCOPE_FORBIDDEN'
    );
  });

  it('AC-PUP-01-01: a valid batch is recorded with its window and the derived account', async () => {
    const { service } = serviceWith([{ id: S1, account: ACC1, warehouse: 'WH-1' }]);
    const { data } = await service.create(actor, body([S1.toUpperCase()]), KEY, CID);
    assert.deepEqual(data, {
      id: 'p1',
      status: 'REQUESTED',
      carrier_account_id: ACC1,
      carrier_code: 'GHN',
      warehouse_id: W1,
      pickup_date: '2026-12-03',
      shift: 'AFTERNOON',
      window_start: '2026-12-03T06:00:00.000Z',
      window_end: '2026-12-03T10:00:00.000Z',
      shipment_ids: [S1],
      created_by: 'u1',
      created_at: NOW.toISOString(),
    });
  });
});

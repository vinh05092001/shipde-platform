import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { decodeCursor, encodeCursor, listQuery } from './pickup-list-input';
import { PickupLifecycleService } from './pickup-lifecycle.service';
import { pickupReadableWhere } from './pickup-request-access';
import { rewritePickupPath } from './pickup-request-http';

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const W2 = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const ACC1 = '1a2b3c4d-1a2b-4c3d-8e9f-0a1b2c3d4e01';
const REQ = '5c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e40';
const REQ2 = '5c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e41';
const S1 = '9b2d3c4e-1a2b-4c3d-8e9f-0a1b2c3d4e51';
const CID = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c';
const NOW = new Date('2026-12-03T02:30:00Z');
const START = new Date('2026-12-04T01:00:00Z');

async function rejection(run: () => unknown): Promise<CanonicalApiException> {
  try {
    await run();
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException, String(error));
    return error;
  }
  return assert.fail('expected a canonical error');
}

const fieldsOf = (e: CanonicalApiException) => (e.fields ?? []).map((f) => `${f.field}:${f.code}`);

type Setup = {
  status?: string;
  warehouse?: string;
  grants?: { warehouses: string[]; accounts: string[] };
  tenantWide?: boolean;
  rows?: { id: string; window_start: Date }[];
};

/** REQ at W1/ACC1 holding S1; the actor holds W1 and every account. */
function serviceWith(setup: Setup = {}) {
  const { status = 'REQUESTED', warehouse = W1 } = setup;
  const { grants = { warehouses: [W1], accounts: ['*'] } } = setup;
  const calls: Record<string, unknown[]> = { moved: [], release: [], audit: [], list: [] };
  const row = (id: string, window_start: Date, state = status) => ({
    id,
    status: state,
    carrier_account_id: ACC1,
    carrier_code: 'GHN',
    warehouse_id: warehouse,
    pickup_date: new Date('2026-12-04T00:00:00Z'),
    shift: 'MORNING',
    window_start,
    window_end: new Date(window_start.getTime() + 4 * 3_600_000),
    created_by: 'u1',
    created_at: NOW,
    cancelled_at: state === 'CANCELLED' ? NOW : null,
    cancelled_by: state === 'CANCELLED' ? 'u1' : null,
    items: [{ shipment_id: S1 }],
  });
  let current = status;
  const tx = {
    user: {
      findFirst: async () => ({
        role: 'WAREHOUSE',
        custom_role_id: null,
        merchant_id: 'm1',
        status: 'ACTIVE',
        store_scopes: [],
        warehouse_scopes: grants.warehouses,
        carrier_account_scopes: grants.accounts,
      }),
    },
    deviceSession: { findFirst: async () => ({ id: 's1' }) },
    warehouse: { findMany: async () => [{ id: W1, code: 'WH-1' }] },
    branch: { findMany: async () => [] },
    pickupRequest: {
      findFirst: async ({ where }: { where: { id: string } }) =>
        where.id === REQ ? row(REQ, START, current) : null,
      updateMany: async (args: { data: { status: string } }) => {
        calls.moved.push(args);
        current = args.data.status;
        return { count: 1 };
      },
      findMany: async (args: unknown) => {
        calls.list.push(args);
        return (setup.rows ?? []).map((r) => row(r.id, r.window_start));
      },
    },
    pickupRequestItem: {
      updateMany: async (args: unknown) => (calls.release.push(args), { count: 1 }),
    },
    auditLog: { create: async (args: unknown) => (calls.audit.push(args), {}) },
    $queryRaw: async () => [{ now: NOW }],
  };
  const db = { extended: { $transaction: (run: (t: typeof tx) => unknown) => run(tx) } };
  const perms = ['shipment:print_handover', ...(setup.tenantWide ? ['search:tenant_wide'] : [])];
  const snapshot = { userId: 'u1', merchantId: 'm1', role: 'WAREHOUSE' };
  const rbac = {
    lockAndAuthorizeActor: async () => ({ actorSnapshot: snapshot, permSet: new Set(perms) }),
    getActorPermissions: async () => perms,
  } as unknown as RbacService;
  return { service: new PickupLifecycleService(db as unknown as PrismaService, rbac), calls };
}

const actor = {
  userId: 'u1',
  merchantId: 'm1',
  role: 'WAREHOUSE',
  sessionId: 's1',
} as ActorContext;

describe('FEAT-PUP-01 A2 pickup lifecycle', () => {
  it('AC-PUP-01-10: a cancel releases every shipment once; a repeat returns it unchanged', async () => {
    const { service, calls } = serviceWith();
    const { data, meta } = await service.cancel(actor, REQ.toUpperCase(), CID);
    assert.equal(meta.correlation_id, CID);
    assert.equal(data.status, 'CANCELLED');
    assert.equal(data.cancelled_at, NOW.toISOString());
    assert.equal(data.cancelled_by, 'u1');
    assert.deepEqual(calls.moved, [
      {
        where: { id: REQ, merchant_id: 'm1', status: 'REQUESTED' },
        data: { status: 'CANCELLED', cancelled_at: NOW, cancelled_by: 'u1' },
      },
    ]);
    assert.deepEqual(calls.release, [
      {
        where: { merchant_id: 'm1', pickup_request_id: REQ, released_at: null },
        data: { released_at: NOW },
      },
    ]);
    const audit = calls.audit[0] as { data: { action: string; new_value: unknown } };
    assert.equal(audit.data.action, 'PICKUP_REQUEST_CANCEL');
    assert.deepEqual(audit.data.new_value, {
      correlation_id: CID,
      warehouse_id: W1,
      carrier_account_id: ACC1,
      released_count: 1,
    });
    const again = serviceWith({ status: 'CANCELLED' });
    const repeat = await again.service.cancel(actor, REQ, CID);
    assert.equal(repeat.data.status, 'CANCELLED');
    assert.equal(again.calls.moved.length + again.calls.release.length, 0);
    assert.equal(again.calls.audit.length, 0);
  });

  it('AC-PUP-01-11: handed-over, foreign and out-of-scope requests are not cancelled', async () => {
    const handed = serviceWith({ status: 'HANDED_OVER' });
    const refused = await rejection(() => handed.service.cancel(actor, REQ, CID));
    assert.equal(refused.getStatus(), 409);
    assert.equal(refused.code, 'PICKUP_CANCEL_NOT_ALLOWED');
    const missing = await rejection(() => serviceWith().service.cancel(actor, REQ2, CID));
    assert.equal(missing.code, 'RESOURCE_NOT_FOUND');
    const malformed = await rejection(() => serviceWith().service.cancel(actor, 'invalid', CID));
    assert.equal(malformed.code, 'RESOURCE_NOT_FOUND');
    const w2 = serviceWith({ grants: { warehouses: [W2], accounts: ['*'] } });
    assert.equal((await rejection(() => w2.service.cancel(actor, REQ, CID))).getStatus(), 404);
    const reader = serviceWith({ grants: { warehouses: [], accounts: ['*'] }, tenantWide: true });
    const forbidden = await rejection(() => reader.service.cancel(actor, REQ, CID));
    assert.equal(forbidden.code, 'SCOPE_FORBIDDEN');
    for (const s of [handed, w2, reader]) assert.equal(s.calls.moved.length, 0);
    assert.equal(
      rewritePickupPath('/api/v1/pickup-requests/%FF/cancel'),
      '/api/v1/pickup-requests/invalid/cancel'
    );
  });

  it('AC-PUP-01-12: the list parses its query into one 400 listing every bad field', () => {
    const ok = listQuery({ pickup_date: '2026-12-04', warehouse_id: W1.toUpperCase() });
    assert.deepEqual(ok, {
      pickup_date: '2026-12-04',
      warehouse_id: W1,
      status: null,
      limit: 50,
      after: null,
    });
    let e: CanonicalApiException | undefined;
    try {
      listQuery({
        pickup_date: ['2026-12-04', '2026-12-05'],
        warehouse_id: 'w1',
        status: 'SUBMITTED',
        limit: '101',
        cursor: 'nope',
        phone: '09',
      });
    } catch (error) {
      e = error as CanonicalApiException;
    }
    assert.equal(e?.code, 'VALIDATION_ERROR');
    assert.deepEqual(fieldsOf(e!), [
      'query:UNKNOWN_FIELD',
      'pickup_date:REPEATED',
      'warehouse_id:INVALID',
      'status:INVALID',
      'limit:INVALID',
      'cursor:INVALID',
    ]);
    assert.throws(() => listQuery({}), CanonicalApiException);
    assert.throws(() => listQuery({ pickup_date: '2026-02-30' }), CanonicalApiException);
    const cursor = encodeCursor({ window_start: START, id: REQ });
    assert.deepEqual(decodeCursor(cursor), { window_start: START, id: REQ });
    assert.equal(decodeCursor(Buffer.from('["x","y"]').toString('base64url')), null);
  });

  it('AC-PUP-01-12: the read scope is part of the list query, and pages carry a cursor', async () => {
    const none = { all: false, ids: [] };
    const scoped = { tenantWide: false, branches: none, warehouses: { all: false, ids: [W2] } };
    assert.deepEqual(pickupReadableWhere({ ...scoped, accounts: { all: true, ids: [] } }), {
      warehouse_id: { in: [W2] },
    });
    assert.deepEqual(pickupReadableWhere({ ...scoped, tenantWide: true, accounts: none }), {});
    assert.deepEqual(pickupReadableWhere({ ...scoped, accounts: none }), {
      warehouse_id: { in: [W2] },
      carrier_account_id: { in: [] },
    });
    const rows = [
      { id: REQ, window_start: START },
      { id: REQ2, window_start: START },
    ];
    const { service, calls } = serviceWith({ rows });
    const page = await service.list(actor, { pickup_date: '2026-12-04', limit: '1' }, CID);
    assert.deepEqual(
      page.data.map((r) => r.id),
      [REQ]
    );
    assert.equal(page.meta.next_cursor, encodeCursor({ window_start: START, id: REQ }));
    const query = calls.list[0] as { where: { AND: unknown[] }; take: number; orderBy: unknown };
    assert.equal(query.take, 2);
    assert.deepEqual(query.orderBy, [{ window_start: 'asc' }, { id: 'asc' }]);
    assert.deepEqual(query.where.AND.slice(0, 2), [
      { merchant_id: 'm1', pickup_date: new Date('2026-12-04T00:00:00Z') },
      { warehouse_id: { in: [W1] } },
    ]);
    const next = await service.list(
      actor,
      { pickup_date: '2026-12-04', cursor: page.meta.next_cursor! },
      CID
    );
    assert.equal(next.meta.next_cursor, null);
    const after = (calls.list[1] as { where: { AND: unknown[] } }).where.AND[4];
    assert.deepEqual(after, {
      OR: [{ window_start: { gt: START } }, { window_start: START, id: { gt: REQ } }],
    });
  });
});

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { handoverDue, handoverInput } from './pickup-handover-input';
import { PickupHandoverService } from './pickup-handover.service';
import { rewritePickupPath } from './pickup-request-http';

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const W2 = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const ACC1 = '1a2b3c4d-1a2b-4c3d-8e9f-0a1b2c3d4e01';
const ACC2 = '1a2b3c4d-1a2b-4c3d-8e9f-0a1b2c3d4e02';
const REQ = '5c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e40';
const S1 = '9b2d3c4e-1a2b-4c3d-8e9f-0a1b2c3d4e51';
const S2 = '9b2d3c4e-1a2b-4c3d-8e9f-0a1b2c3d4e52';
const S3 = '9b2d3c4e-1a2b-4c3d-8e9f-0a1b2c3d4e53';
const CID = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c';
const KEY = 'handover-key-000000001';
/** 2026-12-03 09:30 in Vietnam. */
const NOW = new Date('2026-12-03T02:30:00Z');
const TODAY = new Date('2026-12-03T00:00:00Z');
/** A stored handover of REQ: S1 handed over, S2 missing. */
const PRIOR = {
  id: 'h0',
  pickup_request_id: REQ,
  status: 'PARTIAL',
  expected_count: 2,
  handed_over_count: 1,
  recorded_by: 'u1',
  recorded_at: NOW,
};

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
  warehouse?: string;
  account?: string;
  pickup_date?: Date;
  grants?: { warehouses: string[]; accounts: string[] };
  tenantWide?: boolean;
  prior?: { request_hash: string };
  recorded?: boolean;
  status?: string;
};

/** A request for S1 and S2 at W1/ACC1 dated today; the actor holds W1 and every account. */
function serviceWith(setup: Setup = {}) {
  const { warehouse = W1, account = ACC1, pickup_date = TODAY, status = 'REQUESTED' } = setup;
  const { grants = { warehouses: [W1], accounts: ['*'] } } = setup;
  const calls: Record<string, unknown[]> = {
    handover: [],
    items: [],
    release: [],
    audit: [],
    moved: [],
  };
  const stored: { data?: Record<string, unknown>; items?: Record<string, unknown>[] } = {};
  const tx = {
    user: {
      findFirst: async () => ({
        store_scopes: [],
        warehouse_scopes: grants.warehouses,
        carrier_account_scopes: grants.accounts,
      }),
    },
    warehouse: {
      findMany: async () => [
        { id: W1, code: 'WH-1' },
        { id: W2, code: 'WH-2' },
      ],
    },
    branch: { findMany: async () => [] },
    pickupRequest: {
      findFirst: async ({ where }: { where: { id: string } }) =>
        where.id === REQ
          ? { id: REQ, warehouse_id: warehouse, carrier_account_id: account, pickup_date, status }
          : null,
      updateMany: async (args: unknown) => (calls.moved.push(args), { count: 1 }),
    },
    pickupHandover: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        if (where.idempotency_key) return setup.prior ? { id: 'h0', ...setup.prior } : null;
        if (where.pickup_request_id) return setup.recorded ? { id: 'h0' } : null;
        if (where.id === 'h0')
          return { ...PRIOR, items: [{ shipment_id: S1, outcome: 'HANDED_OVER' }] };
        const data = stored.data;
        return (
          data && {
            ...data,
            id: 'h1',
            recorded_at: NOW,
            items: [...(stored.items ?? [])].sort((a, b) =>
              String(a.shipment_id).localeCompare(String(b.shipment_id))
            ),
          }
        );
      },
      create: async (args: { data: Record<string, unknown> }) => {
        calls.handover.push(args);
        stored.data = args.data;
        return { id: 'h1' };
      },
    },
    pickupHandoverItem: {
      createMany: async (args: { data: Record<string, unknown>[] }) => {
        calls.items.push(args);
        stored.items = args.data;
        return { count: args.data.length };
      },
    },
    pickupRequestItem: {
      findMany: async () => [{ shipment_id: S1 }, { shipment_id: S2 }],
      updateMany: async (args: unknown) => (calls.release.push(args), { count: 1 }),
    },
    auditLog: { create: async (args: unknown) => (calls.audit.push(args), {}) },
    $queryRaw: async () => [{ now: NOW }],
  };
  const db = { extended: { $transaction: (run: (t: typeof tx) => unknown) => run(tx) } };
  const perms = ['shipment:print_handover', ...(setup.tenantWide ? ['search:tenant_wide'] : [])];
  const rbac = {
    lockAndAuthorizeActor: async () => ({
      actorSnapshot: { userId: 'u1', merchantId: 'm1', role: 'WAREHOUSE' },
      permSet: new Set(perms),
    }),
  } as unknown as RbacService;
  return { service: new PickupHandoverService(db as unknown as PrismaService, rbac), calls };
}

const actor = { userId: 'u1', merchantId: 'm1', role: 'WAREHOUSE' } as ActorContext;
const handed = (ids: string[]) => ({ handed_over_shipment_ids: ids });

describe('FEAT-PUP-02 pickup handover', () => {
  it('AC-PUP-02-01: records expected against handed over and releases the missing one', async () => {
    const { service, calls } = serviceWith();
    const { data, meta } = await service.record(actor, REQ, handed([S2.toUpperCase()]), KEY, CID);
    assert.equal(meta.correlation_id, CID);
    assert.deepEqual(data, {
      id: 'h1',
      pickup_request_id: REQ,
      status: 'PARTIAL',
      expected_count: 2,
      handed_over_count: 1,
      missing_count: 1,
      items: [
        { shipment_id: S1, outcome: 'MISSING' },
        { shipment_id: S2, outcome: 'HANDED_OVER' },
      ],
      recorded_by: 'u1',
      recorded_at: NOW.toISOString(),
    });
    const release = calls.release[0] as { where: { shipment_id: { in: string[] } } };
    assert.deepEqual(release.where.shipment_id.in, [S1]);
    const audit = calls.audit[0] as { data: { new_value: Record<string, unknown> } };
    assert.deepEqual(audit.data.new_value, {
      correlation_id: CID,
      pickup_request_id: REQ,
      expected_count: 2,
      handed_over_count: 1,
      missing_count: 1,
    });
    const full = serviceWith();
    const all = await full.service.record(actor, REQ, handed([S1, S2]), KEY, 'not-a-uuid');
    assert.equal(all.data.status, 'COMPLETE');
    assert.equal(full.calls.release.length, 0);
    const audited = full.calls.audit[0] as { data: { new_value: Record<string, unknown> } };
    assert.equal('correlation_id' in audited.data.new_value, false);
  });

  it('AC-PUP-02-02: one key names one handover; a request has one handover', async () => {
    const first = serviceWith();
    await first.service.record(actor, REQ, handed([S1]), KEY, CID);
    const hash = (first.calls.handover[0] as { data: { request_hash: string } }).data.request_hash;
    const replay = serviceWith({ prior: { request_hash: hash }, recorded: true });
    const replayed = await replay.service.record(actor, REQ, handed([S1]), KEY, CID);
    assert.equal(replayed.data.id, 'h0');
    assert.equal(replayed.data.missing_count, 1);
    assert.equal(replay.calls.handover.length + replay.calls.release.length, 0);
    const changed = serviceWith({ prior: { request_hash: hash } });
    const conflict = await rejection(() =>
      changed.service.record(actor, REQ, handed([S2]), KEY, CID)
    );
    assert.equal(conflict.code, 'IDEMPOTENCY_CONFLICT');
    const again = serviceWith({ recorded: true });
    const twice = await rejection(() => again.service.record(actor, REQ, handed([S1]), KEY, CID));
    assert.equal(twice.code, 'HANDOVER_ALREADY_RECORDED');
    assert.equal(again.calls.handover.length, 0);
  });

  it('AC-PUP-01-11: a handover hands the request over; a cancelled request takes none', async () => {
    const { service, calls } = serviceWith();
    await service.record(actor, REQ, handed([S1, S2]), KEY, CID);
    assert.deepEqual(calls.moved, [
      {
        where: { id: REQ, merchant_id: 'm1', status: 'REQUESTED' },
        data: { status: 'HANDED_OVER' },
      },
    ]);
    const cancelled = serviceWith({ status: 'CANCELLED' });
    const refused = await rejection(() =>
      cancelled.service.record(actor, REQ, handed([S1]), KEY, CID)
    );
    assert.equal(refused.code, 'PICKUP_NOT_OPEN');
    assert.equal(cancelled.calls.handover.length + cancelled.calls.moved.length, 0);
  });

  it('AC-PUP-02-03: a foreign shipment and an early handover are refused', async () => {
    const { service, calls } = serviceWith();
    const foreign = await rejection(() => service.record(actor, REQ, handed([S1, S3]), KEY, CID));
    assert.equal(foreign.code, 'HANDOVER_NOT_ALLOWED');
    assert.deepEqual(fieldsOf(foreign), ['handed_over_shipment_ids[1]:NOT_IN_REQUEST']);
    const tomorrow = new Date('2026-12-04T00:00:00Z');
    const early = serviceWith({ pickup_date: tomorrow });
    const due = await rejection(() => early.service.record(actor, REQ, handed([S1]), KEY, CID));
    assert.equal(due.code, 'PICKUP_NOT_DUE');
    assert.equal(calls.handover.length + early.calls.handover.length, 0);
    // 00:00 of the pickup date in Vietnam is 17:00 UTC the day before.
    assert.equal(handoverDue(tomorrow, new Date('2026-12-03T16:59:59Z')), false);
    assert.equal(handoverDue(tomorrow, new Date('2026-12-03T17:00:00Z')), true);
  });

  it('AC-PUP-02-04: one 400 lists every invalid field without echoing names', async () => {
    const e = await rejection(() =>
      handoverInput({ handed_over_shipment_ids: [S1, 'x', S1.toUpperCase()], phone: '09' }, 'short')
    );
    assert.equal(e.code, 'VALIDATION_ERROR');
    assert.deepEqual(fieldsOf(e), [
      'Idempotency-Key:INVALID',
      'body:UNKNOWN_FIELD',
      'handed_over_shipment_ids[1]:INVALID',
      'handed_over_shipment_ids[2]:DUPLICATE',
    ]);
    assert.ok(!JSON.stringify(e.getResponse()).includes('phone'));
    const missing = await rejection(() => handoverInput({}, KEY));
    assert.deepEqual(fieldsOf(missing), ['handed_over_shipment_ids:INVALID']);
    assert.deepEqual(handoverInput(handed([]), KEY).handed_over_shipment_ids, []);
  });

  it('AC-PUP-02-06: the request must be readable (404) and writable (403)', async () => {
    const elsewhere = serviceWith({ warehouse: W2 });
    const hidden = await rejection(() =>
      elsewhere.service.record(actor, REQ, handed([]), KEY, CID)
    );
    assert.equal(hidden.code, 'RESOURCE_NOT_FOUND');
    const wide = serviceWith({ warehouse: W2, tenantWide: true });
    const read = await rejection(() => wide.service.record(actor, REQ, handed([]), KEY, CID));
    assert.equal(read.code, 'SCOPE_FORBIDDEN');
    const accounts = { warehouses: [W1], accounts: [ACC2] };
    const account = serviceWith({ grants: accounts });
    const other = await rejection(() => account.service.record(actor, REQ, handed([]), KEY, CID));
    assert.equal(other.code, 'RESOURCE_NOT_FOUND');
    const bad = serviceWith();
    const odd = await rejection(() => bad.service.record(actor, 'invalid', handed([]), KEY, CID));
    assert.equal(odd.code, 'RESOURCE_NOT_FOUND');
  });

  it('AC-PUP-02-07: an undecodable id before /handover is rewritten for the canonical 404', () => {
    const path = '/api/v1/pickup-requests/%FF/handover';
    assert.equal(rewritePickupPath(path), '/api/v1/pickup-requests/invalid/handover');
    assert.equal(
      rewritePickupPath(`/api/v1/pickup-requests/${REQ}/handover`),
      `/api/v1/pickup-requests/${REQ}/handover`
    );
  });
});

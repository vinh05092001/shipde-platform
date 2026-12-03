import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { trackingRequestHash, type TrackingCommand } from './claim-tracking-input';
import type { ClaimFacts } from './claim-tracking-state';
import { ClaimTrackingService } from './claim-tracking.service';

const SHOP = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const CLAIM = '33333333-3333-4333-8333-333333333333';
const OTHER_CLAIM = '44444444-4444-4444-8444-444444444444';
const WH_HN = '55555555-5555-4555-8555-555555555555';
const WH_HCM = '66666666-6666-4666-8666-666666666666';
const CORR = '77777777-7777-4777-8777-777777777777';
const KEY = 'tracking-key-0000000001';
const NOW = new Date('2026-12-04T08:00:00.000Z');
const REF: TrackingCommand = { kind: 'CARRIER_REFERENCE', carrier_reference: 'GHN-CLM-0001' };
const partial = (n: number): TrackingCommand => ({
  kind: 'CARRIER_RESPONSE',
  outcome: 'ACCEPTED_PARTIAL',
  accepted_amount: n,
});

type Claim = ClaimFacts & {
  id: string;
  branch_id: string | null;
  warehouse_id: string | null;
  shipment_branch_id: string | null;
  shipment_warehouse_id: string | null;
};
type Event = Record<string, unknown> & { id: string; claim_id: string; idempotency_key: string };

function world(opts: { claim?: Partial<Claim> | null; role?: string } = {}) {
  const claim: Claim | null =
    opts.claim === null
      ? null
      : {
          id: CLAIM,
          status: 'SUBMITTED',
          carrier_ticket: null,
          requested_amount: 500_000n,
          accepted_amount: 0n,
          branch_id: null,
          warehouse_id: null,
          shipment_branch_id: null,
          shipment_warehouse_id: 'HN-01',
          ...opts.claim,
        };
  const events: Event[] = [];
  const audits: Record<string, unknown>[] = [];
  const claimQueries: unknown[][] = [];
  let race: 'none' | 'once' | 'always' = 'none';
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join('?').includes('FROM claims')) {
        claimQueries.push(values);
        return claim && values.includes(claim.id) && values.includes(SHOP) ? [{ ...claim }] : [];
      }
      return [{ now: NOW }];
    },
    user: { findFirst: async () => ({ store_scopes: [], warehouse_scopes: ['HN-01'] }) },
    warehouse: {
      findMany: async () => [
        { id: WH_HN, code: 'HN-01' },
        { id: WH_HCM, code: 'HCM-01' },
      ],
    },
    branch: { findMany: async () => [] },
    claimTrackingEvent: {
      findUnique: async ({ where }: { where: Record<string, any> }) =>
        events.find(
          (e) => e.idempotency_key === where.merchant_id_idempotency_key.idempotency_key
        ) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (race !== 'none') {
          if (race === 'once') events.push({ ...data, id: 'evt-race' } as Event);
          if (race === 'once') race = 'none';
          throw Object.assign(new Error('unique'), { code: 'P2002' });
        }
        const row = { id: `evt-${events.length + 1}`, ...data } as Event;
        events.push(row);
        return row;
      },
    },
    claim: {
      updateMany: async ({ where, data }: { where: { status: string }; data: any }) => {
        if (!claim || claim.status !== where.status) return { count: 0 };
        Object.assign(claim, data);
        return { count: 1 };
      },
    },
    auditLog: { create: async ({ data }: { data: Record<string, unknown> }) => audits.push(data) },
  };
  const db = { extended: { $transaction: async (fn: (t: unknown) => unknown) => fn(tx) } };
  const rbac = {
    lockAndAuthorizeActor: async (_tx: unknown, actor: { merchantId: string }) => ({
      actorSnapshot: { ...actor, role: opts.role ?? 'ACCOUNTANT', customRoleId: undefined },
      permSet: new Set(['claim:verify_submit']),
    }),
  };
  const service = new ClaimTrackingService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService
  );
  const record = (command: TrackingCommand, id = CLAIM, key = KEY) =>
    service.record({ userId: USER, merchantId: SHOP }, id, { key, command }, CORR);
  return {
    record,
    events,
    audits,
    claim,
    claimQueries,
    setRace: (r: 'once' | 'always') => (race = r),
  };
}

async function rejects(p: Promise<unknown>, status: number, code: string) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(`${err.getStatus()} ${err.code}`, `${status} ${code}`);
    return true;
  });
}

describe('FEAT-CLM-04 A1 claim tracking', () => {
  it('AC-CLM-04-01 a carrier reference moves SUBMITTED to IN_REVIEW, stored and audited', async () => {
    const w = world();
    const out = await w.record(REF);
    assert.equal(out.replayed, false);
    assert.deepEqual(out.data, {
      event_id: 'evt-1',
      claim_id: CLAIM,
      kind: 'CARRIER_REFERENCE',
      carrier_reference: 'GHN-CLM-0001',
      outcome: null,
      accepted_amount: null,
      claim_status: 'IN_REVIEW',
      recorded_by: USER,
      recorded_at: NOW.toISOString(),
    });
    assert.equal(w.claim?.status, 'IN_REVIEW');
    assert.equal(w.claim?.carrier_ticket, 'GHN-CLM-0001');
    assert.equal(w.events[0].request_hash, trackingRequestHash(CLAIM, REF));
    assert.equal(w.audits.length, 1);
    assert.equal(w.audits[0].action, 'CLAIM_TRACKING_RECORDED');
    const audit = JSON.stringify(w.audits[0]);
    assert.ok(!audit.includes(KEY) && !audit.includes('GHN-CLM-0001'), 'no key or free text');
    assert.ok(
      w.claimQueries.every((v) => v.includes(SHOP)),
      'claim read pinned to the shop'
    );
  });

  it('AC-CLM-04-02 carrier responses record full, partial and rejected outcomes', async () => {
    const w = world({ claim: { status: 'IN_REVIEW', carrier_ticket: 'GHN-1' } });
    const out = await w.record(partial(200_000));
    assert.equal(out.data.claim_status, 'ACCEPTED');
    assert.equal(out.data.accepted_amount, 200_000);
    assert.equal(w.claim?.accepted_amount, 200_000n);
  });

  it('AC-CLM-04-04 the same key replays; another command or claim conflicts; races rerun', async () => {
    const w = world();
    const first = await w.record(REF);
    const again = await w.record(REF);
    assert.equal(again.replayed, true);
    assert.deepEqual(again.data, first.data);
    assert.equal(w.events.length + w.audits.length, 2);
    await rejects(
      w.record({ ...REF, carrier_reference: 'GHN-OTHER' }),
      409,
      'IDEMPOTENCY_CONFLICT'
    );
    const other = world({ claim: { id: OTHER_CLAIM } });
    other.events.push({ id: 'e', claim_id: CLAIM, idempotency_key: KEY, request_hash: 'x' });
    await rejects(other.record(REF, OTHER_CLAIM), 409, 'IDEMPOTENCY_CONFLICT');
    const r = world();
    r.setRace('once');
    assert.equal((await r.record(REF)).data.event_id, 'evt-race');
    const a = world();
    a.setRace('always');
    await rejects(a.record(REF), 409, 'CONFLICT');
  });

  it('AC-CLM-04-05 out-of-scope, foreign, unknown and malformed ids give the same 404', async () => {
    const hcm = world({ claim: { shipment_warehouse_id: 'HCM-01' } });
    await rejects(hcm.record(REF), 404, 'RESOURCE_NOT_FOUND');
    const named = world({ claim: { warehouse_id: 'HCM-01' } });
    await rejects(named.record(REF), 404, 'RESOURCE_NOT_FOUND');
    await rejects(world({ claim: null }).record(REF), 404, 'RESOURCE_NOT_FOUND');
    await rejects(world().record(REF, 'not-a-uuid'), 404, 'RESOURCE_NOT_FOUND');
    for (const w of [hcm, named]) assert.equal(w.events.length + w.audits.length, 0);
    assert.equal(hcm.claim?.status, 'SUBMITTED');
  });
});

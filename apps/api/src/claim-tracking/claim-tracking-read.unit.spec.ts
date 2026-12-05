import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AppConfig } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { ClaimTrackingReadService } from './claim-tracking-read.service';

const SHOP = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const CLAIM = '33333333-3333-4333-8333-333333333333';
const SESSION = '44444444-4444-4444-8444-444444444444';
const WH_HN = '55555555-5555-4555-8555-555555555555';
const WH_HCM = '66666666-6666-4666-8666-666666666666';
const NOW = new Date('2026-12-04T08:00:00.000Z');
const at = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);

type Row = Record<string, unknown>;

function step(id: string, hours: number, extra: Row): Row {
  return {
    id,
    claim_id: CLAIM,
    carrier_reference: null,
    outcome: null,
    accepted_amount: null,
    recorded_by: USER,
    recorded_at: at(hours),
    ...extra,
  };
}

/** A partial acceptance, a supplement, then a full acceptance, nothing received yet. */
const STEPS = [
  step('e1', 120, {
    kind: 'CARRIER_REFERENCE',
    carrier_reference: 'GHN-1',
    status_after: 'IN_REVIEW',
  }),
  step('e2', 100, {
    kind: 'CARRIER_RESPONSE',
    outcome: 'ACCEPTED_PARTIAL',
    accepted_amount: 200_000n,
    status_after: 'ACCEPTED',
  }),
  step('e3', 80, { kind: 'SUPPLEMENT', status_after: 'SUBMITTED' }),
  step('e4', 13, {
    kind: 'CARRIER_RESPONSE',
    outcome: 'ACCEPTED_FULL',
    accepted_amount: 500_000n,
    status_after: 'ACCEPTED',
  }),
];

function world(opts: { claim?: Row | null; steps?: Row[]; permissions?: string[] } = {}) {
  const claim: Row | null =
    opts.claim === null
      ? null
      : {
          id: CLAIM,
          status: 'ACCEPTED',
          carrier_ticket: 'GHN-1',
          requested_amount: 500_000n,
          accepted_amount: 500_000n,
          recovered_amount: 0n,
          branch_id: null,
          warehouse_id: null,
          shipment_branch_id: null,
          shipment_warehouse_id: 'HN-01',
          submitted_at: at(150),
          now: NOW,
          ...opts.claim,
        };
  const steps = opts.steps ?? STEPS;
  const claimQueries: unknown[][] = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      claimQueries.push(values);
      return claim && values.includes(claim.id) && values.includes(SHOP) ? [{ ...claim }] : [];
    },
    deviceSession: {
      findFirst: async () => {
        const lastActiveAt = new Date();
        return {
          status: 'ACTIVE',
          expires_at: new Date(lastActiveAt.getTime() + 24 * 60 * 60 * 1000),
          last_active_at: lastActiveAt,
        };
      },
    },
    user: {
      findUnique: async () => ({ status: 'ACTIVE', merchant_id: SHOP }),
      findFirst: async () => ({ store_scopes: [], warehouse_scopes: ['HN-01'] }),
    },
    warehouse: {
      findMany: async () => [
        { id: WH_HN, code: 'HN-01' },
        { id: WH_HCM, code: 'HCM-01' },
      ],
    },
    branch: { findMany: async () => [] },
    claimTrackingEvent: {
      findMany: async ({ where, take }: { where: Row; take: number }) => {
        assert.equal(where.merchant_id, SHOP);
        return steps.slice(0, take);
      },
      findFirst: async ({ where }: { where: Row }) =>
        [...steps].reverse().find((s) => s.kind === where.kind) ?? null,
    },
  };
  const db = { extended: { $transaction: async (fn: (t: unknown) => unknown) => fn(tx) } };
  const rbac = {
    getActorPermissions: async () => opts.permissions ?? ['claim:verify_submit'],
  };
  const service = new ClaimTrackingReadService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService,
    { NOTIFICATION_ESCALATION_HOURS: [4, 12, 24] } as AppConfig
  );
  const actor = { userId: USER, merchantId: SHOP, sessionId: SESSION, role: 'ACCOUNTANT' };
  return { read: (id = CLAIM) => service.read(actor, id), claimQueries };
}

async function rejects(p: Promise<unknown>, status: number, code: string) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(`${err.getStatus()} ${err.code}`, `${status} ${code}`);
    return true;
  });
}

describe('FEAT-CLM-04 A2 claim tracking timeline', () => {
  it('AC-CLM-04-08 current state, three separate amounts and the steps oldest first', async () => {
    const w = world();
    const out = await w.read();
    assert.equal(out.claim_status, 'ACCEPTED');
    assert.equal(out.carrier_reference, 'GHN-1');
    assert.deepEqual(
      [out.requested_amount, out.accepted_amount, out.recovered_amount],
      [500_000, 500_000, 0]
    );
    assert.deepEqual(
      out.events.map((e) => [e.event_id, e.kind, e.claim_status, e.accepted_amount]),
      [
        ['e1', 'CARRIER_REFERENCE', 'IN_REVIEW', null],
        ['e2', 'CARRIER_RESPONSE', 'ACCEPTED', 200_000],
        ['e3', 'SUPPLEMENT', 'SUBMITTED', null],
        ['e4', 'CARRIER_RESPONSE', 'ACCEPTED', 500_000],
      ]
    );
    assert.equal(out.events_truncated, false);
    assert.equal(out.as_of, NOW.toISOString());
    assert.ok(
      w.claimQueries.every((v) => v.includes(SHOP)),
      'claim read pinned to the shop'
    );

    const draft = await world({
      claim: { status: 'DRAFT', carrier_ticket: null, accepted_amount: 0n, submitted_at: null },
      steps: [],
    }).read();
    assert.deepEqual(draft.events, []);
    assert.equal(draft.submitted_at, null);
    assert.equal(draft.days_since_submission, null);
    assert.equal(draft.last_response_at, null);
    assert.equal(draft.accepted_unpaid, null);
  });

  it('AC-CLM-04-09 days since submission and since the latest carrier response', async () => {
    const out = await world().read();
    assert.equal(out.days_since_submission, 6);
    assert.equal(out.last_response_at, at(13).toISOString());
    assert.equal(out.days_since_last_response, 0);
  });

  it('AC-CLM-04-10 accepted-but-unpaid aging from the latest acceptance; null once paid', async () => {
    const out = await world().read();
    assert.deepEqual(out.accepted_unpaid, {
      accepted_at: at(13).toISOString(),
      days: 0,
      aging_tier: 2,
    });
    const paid = await world({ claim: { recovered_amount: 500_000n } }).read();
    assert.equal(paid.accepted_unpaid, null);
    const rejected = await world({
      claim: { status: 'REJECTED', accepted_amount: 0n },
      steps: [
        STEPS[0],
        step('r', 2, {
          kind: 'CARRIER_RESPONSE',
          outcome: 'REJECTED',
          accepted_amount: 0n,
          status_after: 'REJECTED',
        }),
      ],
    }).read();
    assert.equal(rejected.accepted_unpaid, null);
  });

  it('AC-CLM-04-11 out-of-scope, unknown and malformed ids give the same 404; no grant is 403', async () => {
    await rejects(
      world({ claim: { shipment_warehouse_id: 'HCM-01' } }).read(),
      404,
      'RESOURCE_NOT_FOUND'
    );
    await rejects(world({ claim: { warehouse_id: 'HCM-01' } }).read(), 404, 'RESOURCE_NOT_FOUND');
    await rejects(world({ claim: null }).read(), 404, 'RESOURCE_NOT_FOUND');
    await rejects(world().read('not-a-uuid'), 404, 'RESOURCE_NOT_FOUND');
    await rejects(world({ permissions: ['order:view'] }).read(), 403, 'FORBIDDEN');
  });
});

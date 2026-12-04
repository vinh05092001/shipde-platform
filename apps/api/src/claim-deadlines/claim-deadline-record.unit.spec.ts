import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { ClaimDeadlineRecordService } from './claim-deadline-record.service';

const SHOP = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const CLAIM = '33333333-3333-4333-8333-333333333333';
const SHIPMENT = '44444444-4444-4444-8444-444444444444';
const POLICY = '55555555-5555-4555-8555-555555555555';
const WH_HN = '66666666-6666-4666-8666-666666666666';
const CORR = '77777777-7777-4777-8777-777777777777';
const NOW = new Date('2026-12-04T03:00:00.000Z');
// Delivered 2026-12-01 local; 30 days → last local day 2026-12-31.
const DELIVERED = new Date('2026-12-01T03:00:00.000Z');
const DEADLINE = '2026-12-31T16:59:59.999Z';

type Opts = {
  claim?: Record<string, unknown> | null;
  versions?: Record<string, unknown>[];
  triggers?: Record<string, Date | null>;
  scopes?: string[];
  clock?: Date;
};

function world(opts: Opts = {}) {
  const claim =
    opts.claim === null
      ? null
      : {
          id: CLAIM,
          status: 'DRAFT',
          claim_type: 'LOST',
          shipment_id: SHIPMENT,
          carrier_code: 'GHN',
          deadline_at: new Date('2027-06-01T00:00:00Z'),
          deadline_policy_version_id: null,
          deadline_trigger_event: null,
          deadline_trigger_at: null,
          branch_id: null,
          warehouse_id: null,
          shipment_branch_id: null,
          shipment_warehouse_id: 'HN-01',
          ...opts.claim,
        };
  const versions = opts.versions ?? [
    {
      id: POLICY,
      version: 2,
      trigger_event: 'DELIVERED',
      deadline_days: 30,
      evidence_requirements: ['PACKING_PHOTO', 'DELIVERY_PROOF'],
      effective_from: new Date('2026-11-01T00:00:00Z'),
      effective_to: null,
    },
  ];
  const updates: Record<string, unknown>[] = [];
  const audits: Record<string, unknown>[] = [];
  const policyWheres: Record<string, unknown>[] = [];
  const claimValues: unknown[][] = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      if (sql.includes('FROM claims c')) {
        claimValues.push(values);
        if (!claim || !values.includes(claim.id) || !values.includes(SHOP)) return [];
        return [{ ...claim }];
      }
      if (sql.includes('FROM shipments s'))
        return [
          {
            picked_up: null,
            delivered: DELIVERED,
            return_received: null,
            statement_received: null,
            ...opts.triggers,
          },
        ];
      if (sql.includes('clock_timestamp()')) return [{ now: opts.clock ?? NOW }];
      return [];
    },
    user: {
      findFirst: async () => ({ store_scopes: [], warehouse_scopes: opts.scopes ?? ['HN-01'] }),
    },
    warehouse: { findMany: async () => [{ id: WH_HN, code: 'HN-01' }] },
    branch: { findMany: async () => [] },
    claimPolicyVersion: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        policyWheres.push(where);
        return versions;
      },
    },
    claim: {
      updateMany: async ({ where, data }: { where: { status: string }; data: object }) => {
        if (!claim || claim.status !== where.status) return { count: 0 };
        updates.push(data as Record<string, unknown>);
        return { count: 1 };
      },
    },
    auditLog: { create: async ({ data }: { data: Record<string, unknown> }) => audits.push(data) },
  };
  const db = { extended: { $transaction: async (fn: (t: unknown) => unknown) => fn(tx) } };
  const rbac = {
    lockAndAuthorizeActor: async (_tx: unknown, actor: { merchantId: string }) => ({
      actorSnapshot: { ...actor, role: 'ACCOUNTANT', customRoleId: undefined },
      permSet: new Set(['claim:verify_submit']),
    }),
  };
  const service = new ClaimDeadlineRecordService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService
  );
  const record = (id = CLAIM) => service.record({ userId: USER, merchantId: SHOP }, id, CORR);
  return { record, updates, audits, policyWheres, claimValues };
}

async function rejects(p: Promise<unknown>, status: number, code: string) {
  await assert.rejects(p, (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), status);
    assert.equal(err.code, code);
    assert.equal(err.retryable, false);
    return true;
  });
}

describe('FEAT-CLM-01 A2 record a claim deadline', () => {
  it('AC-CLM-01-07 stores the deadline with its version, event and instant, audited once', async () => {
    const w = world();
    const { data, changed } = await w.record();
    assert.equal(changed, true);
    assert.equal(data.claim_id, CLAIM);
    assert.equal(data.trigger_source, 'SHIPMENT_EVENT');
    assert.equal(data.expired, false);
    assert.equal(data.evaluated_at, NOW.toISOString());
    assert.equal(data.deadline.deadline_at, DEADLINE);
    assert.equal(data.deadline.deadline_local_date, '2026-12-31');
    assert.equal(data.deadline.trigger_event, 'DELIVERED');
    assert.equal(data.deadline.carrier_code, 'GHN');
    assert.equal(data.deadline.claim_category, 'LOST');
    assert.deepEqual(data.deadline.policy, {
      id: POLICY,
      version: 2,
      effective_from: '2026-11-01',
      effective_to: null,
    });
    // Only the shop's APPROVED versions for the shipment's carrier and the claim's type.
    assert.deepEqual(w.policyWheres[0], {
      merchant_id: SHOP,
      carrier_code: 'GHN',
      claim_category: 'LOST',
      status: 'APPROVED',
    });
    assert.deepEqual(w.updates, [
      {
        deadline_at: new Date(DEADLINE),
        deadline_policy_version_id: POLICY,
        deadline_trigger_event: 'DELIVERED',
        deadline_trigger_at: DELIVERED,
      },
    ]);
    assert.equal(w.audits.length, 1);
    const audit = w.audits[0] as Record<string, any>;
    assert.equal(audit.action, 'CLAIM_DEADLINE_RECORDED');
    assert.equal(audit.entity_id, CLAIM);
    assert.equal(audit.merchant_id, SHOP);
    assert.deepEqual(audit.new_value, {
      deadline_at: DEADLINE,
      policy_version_id: POLICY,
      trigger_event: 'DELIVERED',
      trigger_at: DELIVERED.toISOString(),
      correlation_id: CORR,
    });
  });

  it('AC-CLM-01-07 an unchanged repeat writes nothing and adds no audit row', async () => {
    const w = world({
      claim: {
        deadline_at: new Date(DEADLINE),
        deadline_policy_version_id: POLICY,
        deadline_trigger_event: 'DELIVERED',
        deadline_trigger_at: DELIVERED,
      },
    });
    const { data, changed } = await w.record();
    assert.equal(changed, false);
    assert.equal(data.deadline.deadline_at, DEADLINE);
    assert.equal(w.updates.length, 0);
    assert.equal(w.audits.length, 0);
  });

  it('AC-CLM-01-08 a deadline not after the real time is stored and flagged expired', async () => {
    const atDeadline = world({ clock: new Date(DEADLINE) });
    const first = await atDeadline.record();
    assert.equal(first.data.expired, true);
    assert.equal(first.data.evaluated_at, DEADLINE);
    assert.equal(atDeadline.updates.length, 1);
    const before = await world({ clock: new Date(new Date(DEADLINE).getTime() - 1) }).record();
    assert.equal(before.data.expired, false);
  });

  it('AC-CLM-01-09 no approved version, no record, no covering range, two versions', async () => {
    let w = world({ versions: [] });
    await rejects(w.record(), 422, 'RULE_NOT_APPROVED');
    assert.equal(w.updates.length + w.audits.length, 0);
    w = world({ triggers: { delivered: null } });
    await rejects(w.record(), 409, 'CLAIM_TRIGGER_NOT_RECORDED');
    w = world({ triggers: { delivered: new Date('2026-10-15T03:00:00Z') } });
    await rejects(w.record(), 422, 'RULE_NOT_APPROVED');
    const base = {
      version: 1,
      deadline_days: 7,
      evidence_requirements: ['INVOICE'],
      effective_from: new Date('2026-11-01T00:00:00Z'),
      effective_to: null,
    };
    w = world({
      versions: [
        { ...base, id: POLICY, trigger_event: 'DELIVERED' },
        { ...base, id: SHIPMENT, trigger_event: 'PICKED_UP' },
      ],
      triggers: { picked_up: new Date('2026-11-28T03:00:00Z') },
    });
    await rejects(w.record(), 409, 'CONFLICT');
    assert.equal(w.updates.length + w.audits.length, 0);
  });

  it('AC-CLM-01-09 a claim that is no longer DRAFT keeps its deadline', async () => {
    const w = world({ claim: { status: 'SUBMITTED' } });
    await rejects(w.record(), 409, 'INVALID_STATE_TRANSITION');
    assert.equal(w.updates.length + w.audits.length, 0);
  });

  it('AC-CLM-01-10 other shop, out-of-scope and malformed ids are 404', async () => {
    const other = world({ claim: null });
    await rejects(other.record(), 404, 'RESOURCE_NOT_FOUND');
    // The claim read names the session shop, never a client value.
    assert.ok(other.claimValues[0].includes(SHOP));
    await rejects(world({ scopes: ['HCM-01'] }).record(), 404, 'RESOURCE_NOT_FOUND');
    await rejects(world({ claim: { warehouse_id: 'HCM-01' } }).record(), 404, 'RESOURCE_NOT_FOUND');
    const malformed = world();
    await rejects(malformed.record('invalid'), 404, 'RESOURCE_NOT_FOUND');
    assert.equal(malformed.claimValues.length, 0);
  });
});

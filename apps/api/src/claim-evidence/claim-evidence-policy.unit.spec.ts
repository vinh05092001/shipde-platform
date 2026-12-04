import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claimPolicyFor, type PolicyLookup, withRequirements } from './claim-evidence-policy';
import { checklistView, type EvidenceRows } from './claim-evidence-view';
import {
  CLAIM,
  fixture,
  OTHER,
  policyRow,
  SHIPMENT,
  SHOP,
  uuid,
} from './claim-evidence.unit-support';

const NOW = new Date('2026-12-03T10:00:00Z');
const rows: EvidenceRows = {
  returnRecord: null,
  attachments: [],
  deliveredEvents: [{ id: uuid(3), occurred_at: NOW }],
  statementRows: [],
};
const view = checklistView(
  { id: CLAIM, shipment_id: SHIPMENT, claim_type: 'DAMAGED', status: 'DRAFT' },
  rows
);
const applied = (codes: string[]): PolicyLookup => ({
  policy_day: '2026-12-03',
  policy: policyRow(uuid(70), codes, '2026-01-01', '2026-12-31') as never,
  reason: null,
});
const claimOf = (claim_type = 'DAMAGED', carrier_code = 'GHN') => ({
  claim_type,
  created_at: NOW,
  shipment: { carrier_code },
});
/** A policy reader returning `found` and recording each where it was asked. */
const reader = (found: unknown[]) => {
  const wheres: Record<string, unknown>[] = [];
  const tx = {
    claimPolicyVersion: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        wheres.push(where);
        return found;
      },
    },
  };
  return { tx: tx as never, wheres };
};

test('AC-CLM-02-07 required codes are marked; every one available is COMPLETE', () => {
  const out = withRequirements(view, applied(['DELIVERY_PROOF']));
  assert.deepEqual(
    out.items.filter((i) => i.required).map((i) => i.code),
    ['DELIVERY_PROOF']
  );
  assert.deepEqual(out.completeness, {
    verdict: 'COMPLETE',
    reason: null,
    policy_day: '2026-12-03',
    policy: { id: uuid(70), version: 1, effective_from: '2026-01-01', effective_to: '2026-12-31' },
    required_count: 1,
    missing: [],
  });
  // The A1 checklist is unchanged apart from the overlay.
  assert.equal(out.available_count, view.available_count);
  assert.deepEqual(out.items[3].sources, view.items[3].sources);
});

test('AC-CLM-02-07 a required code without a visible source is INCOMPLETE, missing in checklist order', () => {
  const out = withRequirements(
    view,
    applied(['CORRESPONDENCE', 'CARRIER_STATEMENT', 'DELIVERY_PROOF', 'INVOICE'])
  );
  assert.equal(out.completeness.verdict, 'INCOMPLETE');
  assert.equal(out.completeness.required_count, 4);
  assert.deepEqual(out.completeness.missing, ['INVOICE', 'CARRIER_STATEMENT', 'CORRESPONDENCE']);
});

test('AC-CLM-02-08 no policy, a conflict, an unknown type or carrier: UNKNOWN with the reason', async () => {
  const none = await claimPolicyFor(reader([]).tx, SHOP, claimOf());
  assert.equal(none.reason, 'NO_APPROVED_POLICY');
  const two = [
    policyRow(uuid(71), ['INVOICE'], '2026-01-01'),
    policyRow(uuid(72), ['INVOICE'], '2026-02-01'),
  ];
  assert.equal((await claimPolicyFor(reader(two).tx, SHOP, claimOf())).reason, 'POLICY_CONFLICT');
  for (const [claim, reason] of [
    [claimOf('OTHER'), 'UNSUPPORTED_CLAIM_TYPE'],
    [claimOf('damaged'), 'UNSUPPORTED_CLAIM_TYPE'],
    [claimOf('DAMAGED', 'NINJA_VAN'), 'UNSUPPORTED_CARRIER'],
  ] as const) {
    const r = reader([policyRow(uuid(73), ['INVOICE'], '2026-01-01')]);
    assert.equal((await claimPolicyFor(r.tx, SHOP, claim)).reason, reason);
    assert.equal(r.wheres.length, 0, 'no policy is read for an unsupported claim');
  }
  const out = withRequirements(view, none);
  assert.equal(out.items.length, 7);
  assert.ok(out.items.every((i) => i.required === false));
  assert.deepEqual(out.completeness, {
    verdict: 'UNKNOWN',
    reason: 'NO_APPROVED_POLICY',
    policy_day: '2026-12-03',
    policy: null,
    required_count: 0,
    missing: [],
  });
});

test('AC-CLM-02-08 a stored code outside the seven is never met; other errors still fail the read', async () => {
  const out = withRequirements(view, applied(['DELIVERY_PROOF', 'NOTARISED_LETTER']));
  assert.equal(out.completeness.verdict, 'UNKNOWN');
  assert.equal(out.completeness.reason, 'POLICY_UNREADABLE');
  assert.equal(out.completeness.required_count, 0);
  const broken = {
    claimPolicyVersion: {
      findMany: async () => {
        throw new Error('connection lost');
      },
    },
  };
  await assert.rejects(claimPolicyFor(broken as never, SHOP, claimOf()), /connection lost/);
});

test("AC-CLM-02-09 only the shop's approved version for the local creation day applies", async () => {
  const policies = [
    policyRow(uuid(80), ['INVOICE'], '2026-12-04', null, { merchant_id: OTHER }),
    policyRow(uuid(81), ['INVOICE'], '2026-12-04', null, { status: 'DRAFT', version: 3 }),
    policyRow(uuid(82), ['INVOICE'], '2026-12-04', null, { status: 'REJECTED', version: 4 }),
    policyRow(uuid(83), ['INVOICE'], '2026-01-01', '2026-12-03', { version: 1 }),
    policyRow(uuid(84), ['DELIVERY_PROOF'], '2026-12-04', null, { version: 2 }),
  ];
  // 17:30 UTC on 3 December is 00:30 on 4 December in Asia/Ho_Chi_Minh.
  const f = fixture({ policies, claimCreatedAt: new Date('2026-12-03T17:30:00Z') });
  const { view: out } = await f.service.read(f.actor, CLAIM);
  assert.equal(out.completeness.policy_day, '2026-12-04');
  assert.equal(out.completeness.policy?.id, uuid(84));
  assert.equal(out.completeness.verdict, 'COMPLETE');
  for (const where of f.wheres.claimPolicyVersion) assert.equal(where.merchant_id, SHOP);
  // The same claim created one hour earlier falls on 3 December: only the ended version holds.
  const early = fixture({ policies, claimCreatedAt: new Date('2026-12-03T16:30:00Z') });
  const { view: before } = await early.service.read(early.actor, CLAIM);
  assert.equal(before.completeness.policy?.id, uuid(83));
  assert.deepEqual(before.completeness.missing, ['INVOICE']);
});

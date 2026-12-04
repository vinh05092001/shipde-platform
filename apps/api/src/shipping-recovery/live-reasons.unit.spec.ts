import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { ShipmentRecoveryAccount } from '@shipde/contracts';
import { SEED_ELIGIBILITY_RULES } from '../serviceability/eligibility-rules';
import type { Candidate } from '../serviceability/evaluate';
import {
  UnconnectedProbe,
  type ProbeOutcome,
  type ServiceabilityProbe,
} from '../serviceability/serviceability-probe';
import { liveInput, mergeLive, withLiveReasons, type LiveFacts } from './live-reasons';
import { recoveryActions } from './recovery-plan';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const facts = (over: Partial<LiveFacts> = {}): LiveFacts => ({
  origin: { province_code: '79', district_code: '760', ward_code: '26740' },
  destination: { province_code: '01', district_code: '001', ward_code: '00004' },
  version: {
    weight_gram: 1200,
    length_cm: null,
    width_cm: null,
    height_cm: null,
    cod_vnd: 250000n,
  },
  ...over,
});
const checkable = (account_id = A): ShipmentRecoveryAccount => ({
  account_id,
  carrier_code: 'GHN',
  outcome: 'CHECKABLE',
  reason: null,
  actions: [],
});
const candidate = (accountId = A, code = 'GHN_STD'): Candidate => ({
  account: {
    id: accountId,
    carrier_code: 'GHN',
    environment: 'SANDBOX',
    status: 'ACTIVE',
    expires_at: null,
  },
  service: { code, service_type: 'STANDARD', evidence_level: 'VERIFIED_OFFICIAL' },
});
const answering = (...kinds: ProbeOutcome['kind'][]): ServiceabilityProbe => {
  let call = 0;
  return { check: (_request, answer) => answer({ kind: kinds[call++ % kinds.length] }) };
};
const deps = (probe: ServiceabilityProbe) => ({
  rules: SEED_ELIGIBILITY_RULES,
  probe,
  now: new Date('2026-12-04T00:00:00Z'),
});
async function plan(
  over: Partial<LiveFacts>,
  probe: ServiceabilityProbe,
  editable = true,
  candidates = [candidate()]
) {
  const input = liveInput(facts(over));
  assert.ok(input, 'the live input validates');
  const accounts = await withLiveReasons(
    [checkable()],
    { input, candidates },
    deps(probe),
    editable
  );
  return { accounts, ...recoveryActions([], accounts, editable) };
}

test('AC-AVL-02-07: a carrier rejection is shown with its reason and EDIT_INPUT', async () => {
  const result = await plan({}, answering('REJECTED'));
  assert.deepEqual(result.accounts[0], {
    ...checkable(),
    outcome: 'UNSUPPORTED',
    reason: 'CARRIER_REJECTED',
    actions: ['EDIT_INPUT', 'MANUAL_CARRIER'],
  });
  assert.equal(result.no_option, true);
  assert.deepEqual(result.actions, ['EDIT_INPUT', 'KEEP_DRAFT', 'MANUAL_CARRIER']);
});

test('AC-AVL-02-07: a local eligibility refusal carries the FEAT-AVL-01 reason', async () => {
  const heavy = facts().version;
  assert.ok(heavy);
  const result = await plan({ version: { ...heavy, weight_gram: 60_000 } }, answering('SUPPORTED'));
  assert.equal(result.accounts[0].outcome, 'UNSUPPORTED');
  assert.equal(result.accounts[0].reason, 'WEIGHT_LIMIT_EXCEEDED');
});

test('AC-AVL-02-07: a missing address level is INPUT_REQUIRED, and it wins over a refusal', async () => {
  const noWard = { province_code: '01', district_code: '001', ward_code: null };
  const result = await plan({ destination: noWard }, answering('REJECTED'));
  assert.equal(result.accounts[0].outcome, 'INPUT_REQUIRED');
  assert.equal(result.accounts[0].reason, 'ADDRESS_LEVEL_REQUIRED');
  assert.deepEqual(
    mergeLive(
      checkable(),
      [
        { availability: 'UNSUPPORTED', reasons: [{ code: 'ROUTE_NOT_SERVED' }] },
        { availability: 'INPUT_REQUIRED', reasons: [{ code: 'ADDRESS_LEVEL_REQUIRED' }] },
      ],
      true
    ).outcome,
    'INPUT_REQUIRED'
  );
});

test('AC-AVL-02-07: a timeout, a carrier error or no adapter never becomes unsupported', async () => {
  const throwing: ServiceabilityProbe = {
    check: () => {
      throw new Error('carrier down');
    },
  };
  for (const probe of [
    answering('TIMEOUT'),
    answering('PROVIDER_ERROR'),
    throwing,
    new UnconnectedProbe(),
  ]) {
    const result = await plan({}, probe);
    assert.deepEqual(result.accounts, [checkable()]);
    assert.deepEqual(result.actions, ['CHECK_OPTIONS']);
  }
  // One service refused, another timed out: the option is not removed.
  const mixed = await plan({}, answering('REJECTED', 'TIMEOUT'), true, [
    candidate(A, 'GHN_A'),
    candidate(A, 'GHN_B'),
  ]);
  assert.equal(mixed.accounts[0].outcome, 'CHECKABLE');
});

test('AC-AVL-02-07: without write scope no edit is offered; other accounts are untouched', async () => {
  const readOnly = await plan({}, answering('REJECTED'), false);
  assert.deepEqual(readOnly.accounts[0].actions, ['MANUAL_CARRIER']);
  assert.deepEqual(readOnly.actions, ['KEEP_DRAFT', 'MANUAL_CARRIER']);
  const outage: ShipmentRecoveryAccount = {
    ...checkable(B),
    outcome: 'UNKNOWN_ERROR',
    reason: 'TEMPORARILY_UNAVAILABLE',
    actions: ['RETRY', 'MANUAL_CARRIER'],
  };
  const input = liveInput(facts());
  assert.ok(input);
  const accounts = await withLiveReasons(
    [outage, checkable()],
    { input, candidates: [candidate(B), candidate(A)] },
    deps(answering('REJECTED')),
    true
  );
  assert.deepEqual(accounts[0], outage);
  assert.equal(accounts[1].outcome, 'UNSUPPORTED');
  assert.deepEqual(await withLiveReasons([checkable()], null, deps(answering('REJECTED')), true), [
    checkable(),
  ]);
  // An account without any catalog service is not judged.
  assert.deepEqual(mergeLive(checkable(), [], true), checkable());
});

test('AC-AVL-02-07: the live input is built only from validated codes and the current version', () => {
  const input = liveInput(facts());
  assert.deepEqual(input, {
    origin: { province_code: '79', district_code: '760', ward_code: '26740' },
    destination: { province_code: '01', district_code: '001', ward_code: '00004' },
    parcel: { weight_g: 1200, dimensions_cm: null },
    cod_amount_vnd: 250000,
    goods_categories: ['GENERAL'],
  });
  const version = facts().version;
  assert.ok(version);
  const unconfirmed = { province_code: null, district_code: null, ward_code: null };
  assert.equal(liveInput(facts({ origin: null })), null);
  assert.equal(liveInput(facts({ version: null })), null);
  assert.equal(liveInput(facts({ destination: unconfirmed })), null);
  assert.equal(liveInput(facts({ version: { ...version, length_cm: 30 } })), null);
  assert.equal(liveInput(facts({ version: { ...version, cod_vnd: 10n ** 20n } })), null);
  const boxed = liveInput(
    facts({ version: { ...version, length_cm: 30, width_cm: 20, height_cm: 10 } })
  );
  assert.deepEqual(boxed?.parcel.dimensions_cm, [30, 20, 10]);
});

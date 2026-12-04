import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyMissingStatement } from '../missing-statements/missing-statement-classifier';
import { predictMilestones } from '../missing-statements/settlement-milestones';
import {
  type ApprovedPolicyRow,
  localDeliveryDate,
  predictEffectiveMilestones,
  resolveEffectiveSettlementPolicy,
  toSettlementTerms,
} from './effective-settlement-policy';
import {
  APPROVED_POLICY_SELECT,
  loadApprovedSettlementPolicies,
  MAX_ACCOUNTS_PER_LOAD,
} from './effective-settlement-policy.repository';

const SHOP = '11111111-1111-4111-8111-111111111111';
const ACCOUNT = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const V1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const V2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

function row(patch: Partial<ApprovedPolicyRow> = {}): ApprovedPolicyRow {
  return {
    id: V1,
    carrier_account_id: ACCOUNT,
    version: 1,
    status: 'APPROVED',
    eligibility_days_after_delivery: 2,
    batch_weekdays: [2, 5],
    batch_cutoff_time: '17:00',
    transfer_lag_business_days: 3,
    holidays: [day('2026-12-25')],
    effective_from: day('2026-01-01'),
    effective_to: day('2026-11-30'),
    ...patch,
  };
}

// V1 until 30 Nov inclusive (Tue/Fri 17:00, lag 3); V2 from 1 Dec, open-ended (Mon 10:00, lag 1).
const ROWS: readonly ApprovedPolicyRow[] = [
  row(),
  row({
    id: V2,
    version: 2,
    eligibility_days_after_delivery: 0,
    batch_weekdays: [1],
    batch_cutoff_time: '10:00',
    transfer_lag_business_days: 1,
    holidays: [],
    effective_from: day('2026-12-01'),
    effective_to: null,
  }),
];

function selected(deliveredAt: Date | null, rows = ROWS, account = ACCOUNT) {
  const r = resolveEffectiveSettlementPolicy(rows, account, deliveredAt);
  return r.ok ? r.terms.policy_version_id : r.reason_code;
}

test('AC-SET-01-13 selects the approved version in force on the Asia/Ho_Chi_Minh delivery date', () => {
  // 30 Nov 23:30 local is still V1's last (inclusive) day; 1 Dec 00:30 local is V2, though UTC says 30 Nov.
  assert.equal(localDeliveryDate(new Date('2026-11-30T23:30:00+07:00')), '2026-11-30');
  assert.equal(selected(new Date('2026-11-30T23:30:00+07:00')), V1);
  assert.equal(localDeliveryDate(new Date('2026-12-01T00:30:00+07:00')), '2026-12-01');
  assert.equal(selected(new Date('2026-12-01T00:30:00+07:00')), V2);
  assert.equal(selected(new Date('2026-01-01T00:00:00+07:00')), V1); // inclusive first day
  assert.equal(selected(new Date('2030-06-01T12:00:00+07:00')), V2); // open-ended
  assert.equal(selected(new Date('2026-12-01T00:30:00+07:00'), ROWS, ACCOUNT.toUpperCase()), V2);
});

test('AC-SET-01-13 maps the stored row to FEAT-MIS-01 terms and predicts A, B and C from it', () => {
  const terms = toSettlementTerms(ROWS[0]);
  assert.deepEqual(
    { ...terms, batch_weekdays: [...terms.batch_weekdays], holidays: [...terms.holidays] },
    {
      policy_version_id: V1,
      eligibility_days_after_delivery: 2,
      batch_weekdays: [2, 5],
      batch_cutoff_time: '17:00',
      transfer_lag_business_days: 3,
      holidays: ['2026-12-25'],
    }
  );
  for (const [deliveredAt, version] of [
    [new Date('2026-11-27T10:00:00+07:00'), 0],
    [new Date('2026-12-01T10:00:00+07:00'), 1],
  ] as const) {
    const effective = predictEffectiveMilestones(ROWS, ACCOUNT, deliveredAt);
    assert.equal(effective.policy_version_id, ROWS[version].id);
    assert.deepEqual(
      effective.prediction,
      predictMilestones(deliveredAt, toSettlementTerms(ROWS[version]))
    );
    assert.ok(effective.prediction.ok);
  }
  // V2: delivered Tue 1 Dec 10:00 → A same instant, B Mon 7 Dec 10:00, C end of Tue 8 Dec.
  const v2 = predictEffectiveMilestones(ROWS, ACCOUNT, new Date('2026-12-01T10:00:00+07:00'));
  assert.ok(v2.prediction.ok);
  assert.deepEqual(v2.prediction.milestones, {
    a: '2026-12-01T03:00:00.000Z',
    b: '2026-12-07T03:00:00.000Z',
    c: '2026-12-08T17:00:00.000Z',
  });
});

test('AC-SET-01-14 no version in force, no delivery time or two in force give DATA_INCOMPLETE', () => {
  assert.equal(selected(new Date('2025-12-31T12:00:00+07:00')), 'NO_SETTLEMENT_POLICY');
  assert.equal(selected(new Date('2026-12-05T12:00:00+07:00'), [row()]), 'NO_SETTLEMENT_POLICY');
  assert.equal(
    selected(new Date('2026-06-01T12:00:00+07:00'), ROWS, OTHER),
    'NO_SETTLEMENT_POLICY'
  );
  for (const status of ['DRAFT', 'PENDING_REVIEW', 'REJECTED']) {
    assert.equal(
      selected(new Date('2026-06-01T12:00:00+07:00'), [row({ status })]),
      'NO_SETTLEMENT_POLICY',
      status
    );
  }
  assert.equal(selected(null), 'NO_DELIVERY_TIME');
  assert.equal(selected(new Date(Number.NaN)), 'NO_DELIVERY_TIME');
  const overlap = [row(), row({ id: V2, version: 2, effective_from: day('2026-11-30') })];
  assert.equal(
    selected(new Date('2026-11-30T12:00:00+07:00'), overlap),
    'AMBIGUOUS_SETTLEMENT_POLICY'
  );

  const ambiguous = predictEffectiveMilestones(
    overlap,
    ACCOUNT,
    new Date('2026-11-30T12:00:00+07:00')
  );
  assert.deepEqual(ambiguous, {
    policy_version_id: null,
    prediction: { ok: false, reason_code: 'INVALID_SETTLEMENT_POLICY' },
  });
  const none = predictEffectiveMilestones(ROWS, OTHER, new Date('2026-06-01T12:00:00+07:00'));
  assert.deepEqual(none.prediction, { ok: false, reason_code: 'NO_SETTLEMENT_POLICY' });

  // The classifier receives no terms and answers DATA_INCOMPLETE, never a guessed state.
  const resolved = resolveEffectiveSettlementPolicy(
    overlap,
    ACCOUNT,
    new Date('2026-11-30T12:00:00+07:00')
  );
  const result = classifyMissingStatement({
    now: new Date('2027-01-01T00:00:00Z'),
    delivered_at: new Date('2026-11-30T12:00:00+07:00'),
    terms: resolved.ok ? resolved.terms : null,
    has_statement_line: false,
    valid_exclusion: false,
  });
  assert.equal(result?.state, 'DATA_INCOMPLETE');
});

test('AC-SET-01-15 loads approved versions of the shop accounts in one query without free text', async () => {
  const calls: unknown[] = [];
  const db = {
    settlementPolicyVersion: {
      findMany: async (args: unknown) => {
        calls.push(args);
        return [];
      },
    },
  } as unknown as Parameters<typeof loadApprovedSettlementPolicies>[0];

  await loadApprovedSettlementPolicies(db, SHOP, [ACCOUNT, OTHER, ACCOUNT.toUpperCase()]);
  assert.deepEqual(calls, [
    {
      where: {
        merchant_id: SHOP,
        carrier_account_id: { in: [ACCOUNT, OTHER] },
        status: 'APPROVED',
      },
      select: APPROVED_POLICY_SELECT,
      orderBy: [{ carrier_account_id: 'asc' }, { effective_from: 'asc' }],
    },
  ]);
  assert.equal('source_reference' in APPROVED_POLICY_SELECT, false);
  assert.equal('review_note' in APPROVED_POLICY_SELECT, false);

  assert.deepEqual(await loadApprovedSettlementPolicies(db, SHOP, []), []);
  await assert.rejects(loadApprovedSettlementPolicies(db, 'shop', [ACCOUNT]), TypeError);
  await assert.rejects(loadApprovedSettlementPolicies(db, SHOP, ['not-a-uuid']), TypeError);
  const tooMany = Array.from(
    { length: MAX_ACCOUNTS_PER_LOAD + 1 },
    (_, i) => `00000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`
  );
  await assert.rejects(loadApprovedSettlementPolicies(db, SHOP, tooMany), TypeError);
  assert.equal(calls.length, 1, 'rejected and empty calls read nothing');
});

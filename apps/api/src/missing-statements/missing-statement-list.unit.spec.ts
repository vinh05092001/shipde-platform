import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type ApprovedPolicyRow,
  toSettlementTerms,
} from '../settlement-policies/effective-settlement-policy';
import { classifyMissingPage } from './missing-statement-list';
import {
  type MissingShipmentRow,
  missingPageSql,
  readMissingPage,
} from './missing-statement-list.repository';
import { predictMilestones } from './settlement-milestones';

const SHOP = '11111111-1111-4111-8111-111111111111';
const ACC = '22222222-2222-4222-8222-222222222222';
const ACC2 = '33333333-3333-4333-8333-333333333333';
const V1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const V2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

function policy(patch: Partial<ApprovedPolicyRow>): ApprovedPolicyRow {
  return {
    id: V1,
    carrier_account_id: ACC,
    version: 1,
    status: 'APPROVED',
    eligibility_days_after_delivery: 2,
    batch_weekdays: [2, 5],
    batch_cutoff_time: '17:00',
    transfer_lag_business_days: 3,
    holidays: [],
    effective_from: day('2026-01-01'),
    effective_to: day('2026-11-30'),
    ...patch,
  };
}

const ship = (id: string, account: string, delivered: string | null): MissingShipmentRow => ({
  id,
  tracking_code: `GHN${id.slice(0, 4)}`,
  carrier_account_id: account,
  delivered_at: delivered === null ? null : new Date(delivered),
});

test('AC-MIS-01-06 each waybill is classified against the version in force on its local delivery day', () => {
  const v1 = policy({});
  const v2 = policy({ id: V2, version: 2, effective_from: day('2026-12-01'), effective_to: null });
  // ACC2 has two approved versions in force on the same day: fail closed, never a guess.
  const twinA = policy({
    id: V1.replace('01', '11'),
    carrier_account_id: ACC2,
    effective_to: null,
  });
  const twinB = policy({
    id: V2.replace('02', '12'),
    carrier_account_id: ACC2,
    effective_to: null,
  });
  const rows = [
    ship('00000000-0000-4000-8000-00000000000a', ACC, '2026-11-30T23:30:00+07:00'),
    ship('00000000-0000-4000-8000-00000000000b', ACC, '2026-12-01T00:30:00+07:00'),
    ship('00000000-0000-4000-8000-00000000000c', ACC, '2025-06-01T09:00:00+07:00'),
    ship('00000000-0000-4000-8000-00000000000d', ACC2, '2026-06-01T09:00:00+07:00'),
    ship('00000000-0000-4000-8000-00000000000e', ACC, null),
  ];
  const now = new Date('2027-03-01T00:00:00Z');
  const items = classifyMissingPage(rows, [v1, v2, twinA, twinB], now);

  const expected = (row: MissingShipmentRow, p: ApprovedPolicyRow) => {
    const prediction = predictMilestones(row.delivered_at, toSettlementTerms(p));
    assert.ok(prediction.ok);
    return { ...prediction.milestones };
  };
  assert.deepEqual(items[0], {
    shipment_id: rows[0].id,
    tracking_code: rows[0].tracking_code,
    carrier_account_id: ACC,
    delivered_at: '2026-11-30T16:30:00.000Z',
    state: 'OVERDUE_MISSING_COD_SUSPECTED',
    reason_code: null,
    policy_version_id: V1,
    milestones: expected(rows[0], v1),
  });
  assert.equal(items[1].policy_version_id, V2, 'the next local day uses version 2');
  assert.deepEqual(items[1].milestones, expected(rows[1], v2));
  assert.deepEqual(
    items.slice(2).map((i) => [i.state, i.reason_code, i.policy_version_id, i.milestones]),
    [
      ['DATA_INCOMPLETE', 'NO_SETTLEMENT_POLICY', null, null],
      ['DATA_INCOMPLETE', 'INVALID_SETTLEMENT_POLICY', null, null],
      ['DATA_INCOMPLETE', 'NO_DELIVERY_TIME', null, null],
    ]
  );
  assert.equal(items[4].delivered_at, null);
  assert.ok(
    items.every((i) => i.state !== 'VALID_EXCLUSION'),
    'no exclusion verdict in A2'
  );
  // Before A the same waybill is not eligible yet: no early false alert.
  const early = classifyMissingPage([rows[0]], [v1], new Date('2026-12-01T00:00:00Z'));
  assert.equal(early[0].state, 'NOT_ELIGIBLE');
});

test('AC-MIS-01-07 the page query is tenant-bound, excludes matched and linked waybills and applies the scope', async () => {
  const base = { merchantId: SHOP, accountIds: [ACC, ACC2], page: 3, pageSize: 20 };
  const owner = missingPageSql({ ...base, scope: { tenantWide: true } });
  const sql = owner.text.replace(/\s+/g, ' ');
  assert.match(sql, /WHERE s\.merchant_id = \$1::uuid AND missing_statement_is_delivered/);
  assert.match(sql, /s\.carrier_account_id = ANY\(\$2::uuid\[\]\)/);
  assert.match(
    sql,
    /NOT EXISTS \( SELECT 1 FROM waybill_match_results r WHERE r\.merchant_id = s\.merchant_id AND r\.shipment_id = s\.id AND r\.status = 'MATCHED'\)/
  );
  assert.match(
    sql,
    /NOT EXISTS \( SELECT 1 FROM carrier_statement_line_matches l WHERE l\.merchant_id = s\.merchant_id AND l\.shipment_id = s\.id AND l\.status = 'LINKED'\)/
  );
  assert.match(sql, /missing_statement_delivery_time\(s\.id, s\.delivered_at\) AS delivered_at/);
  assert.match(sql, /ORDER BY delivered_at ASC NULLS FIRST, s\.id ASC LIMIT \$3 OFFSET \$4$/);
  assert.doesNotMatch(sql, /branch_id|warehouse_id/, 'tenant-wide readers have no scope clause');
  assert.deepEqual(owner.values, [SHOP, [ACC, ACC2], 21, 40]);

  const scoped = missingPageSql({
    ...base,
    scope: { tenantWide: false, branches: null, warehouses: ['wh-1', 'WH1'] },
  });
  const s2 = scoped.text.replace(/\s+/g, ' ');
  assert.match(s2, /AND NOT \(s\.branch_id IS NULL AND s\.warehouse_id IS NULL\)/);
  assert.doesNotMatch(s2, /s\.branch_id IS NULL OR/, 'an all-branches grant adds no branch clause');
  assert.match(s2, /AND \(s\.warehouse_id IS NULL OR s\.warehouse_id = ANY\(\$3::text\[\]\)\)/);
  assert.deepEqual(scoped.values, [SHOP, [ACC, ACC2], ['wh-1', 'WH1'], 21, 40]);

  const none = missingPageSql({
    ...base,
    scope: { tenantWide: false, branches: [], warehouses: [] },
  });
  assert.deepEqual(
    none.values.slice(2, 4),
    [[], []],
    'an empty grant keeps only absent dimensions'
  );

  const calls: unknown[] = [];
  const db = { $queryRaw: async (q: unknown) => (calls.push(q), []) };
  await assert.rejects(
    readMissingPage(db as never, { ...base, accountIds: [], scope: { tenantWide: true } }),
    TypeError
  );
  assert.equal(calls.length, 0, 'no account means no shipment read');
  await readMissingPage(db as never, { ...base, scope: { tenantWide: true } });
  assert.equal(calls.length, 1);
});

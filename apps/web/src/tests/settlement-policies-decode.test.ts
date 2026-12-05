import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SettlementPolicy } from '@shipde/contracts';
import {
  decodeListBody,
  isSettlementPolicy,
} from '@/features/settlement-policies/settlement-policies-api';

// FEAT-SET-01 Slice B1 (D15): every answer is decoded against the closed SettlementPolicy schema.
const policy: SettlementPolicy = {
  id: '00000000-0000-4000-8000-000000000001',
  carrier_account_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  version: 1,
  status: 'DRAFT',
  eligibility_days_after_delivery: 2,
  batch_weekdays: [1, 3, 5],
  batch_cutoff_time: '17:00',
  transfer_lag_business_days: 1,
  holidays: ['2026-12-25'],
  source_reference: 'Hợp đồng GHN 2026, điều 4',
  effective_from: '2026-12-01',
  effective_to: null,
  created_by: '11111111-1111-4111-8111-111111111111',
  created_at: '2026-12-02T03:00:00.000Z',
  submitted_by: null,
  submitted_at: null,
  reviewed_by: null,
  reviewed_at: null,
  review_note: null,
};
const page = (data: unknown[], over: Record<string, unknown> = {}) => ({
  data,
  meta: { correlation_id: 'corr-1', page: 1, page_size: 50, ...over },
});

test('AC-SET-01-16: a stored version and a full list page decode', () => {
  assert.equal(isSettlementPolicy(policy), true);
  const rejected = {
    ...policy,
    status: 'REJECTED',
    submitted_by: '22222222-2222-4222-8222-222222222222',
    submitted_at: '2026-12-02T04:00:00Z',
    reviewed_by: '33333333-3333-4333-8333-333333333333',
    reviewed_at: '2026-12-02T05:00:00z',
    review_note: 'Sai phụ lục',
    effective_to: '2027-06-30',
  };
  assert.deepEqual(decodeListBody(page([policy, rejected]), 1), [policy, rejected]);
  assert.deepEqual(decodeListBody(page([]), 1), []);
});

test('AC-SET-01-17: any other shape is a failure, never partial data', () => {
  const broken: [string, unknown][] = [
    ['extra key', { ...policy, merchant_id: 'm1' }],
    ['missing key', Object.fromEntries(Object.entries(policy).filter(([k]) => k !== 'holidays'))],
    ['unknown status', { ...policy, status: 'ACTIVE' }],
    ['weekday 8', { ...policy, batch_weekdays: [8] }],
    ['empty weekdays', { ...policy, batch_weekdays: [] }],
    ['duplicate weekday', { ...policy, batch_weekdays: [1, 1] }],
    ['cutoff 24:00', { ...policy, batch_cutoff_time: '24:00' }],
    ['eligibility 91', { ...policy, eligibility_days_after_delivery: 91 }],
    ['lag -1', { ...policy, transfer_lag_business_days: -1 }],
    ['impossible holiday', { ...policy, holidays: ['2026-02-30'] }],
    ['non-uuid account', { ...policy, carrier_account_id: 'acc-1' }],
    ['bad timestamp', { ...policy, created_at: '2026-12-02' }],
  ];
  for (const [name, item] of broken) {
    assert.equal(isSettlementPolicy(item), false, name);
    assert.equal(decodeListBody(page([policy, item]), 1), null, name);
  }
  assert.equal(decodeListBody(page([policy], { page: 2 }), 1), null, 'other page');
  assert.equal(decodeListBody(page([policy], { page_size: 20 }), 1), null, 'other size');
  assert.equal(decodeListBody(page([policy], { correlation_id: '' }), 1), null, 'no id');
  assert.equal(decodeListBody({ data: [policy] }, 1), null, 'no meta');
});

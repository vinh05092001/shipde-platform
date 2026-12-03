import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { rewriteRecoveryPath } from './recovery-path-guard';
import {
  accountOutcome,
  inputIssues,
  recoveryActions,
  type RecoveryAccount,
  type RecoveryInput,
} from './recovery-plan';

const ID = '00000000-0000-4000-8000-000000000001';
const account = (over: Partial<RecoveryAccount> = {}): RecoveryAccount => ({
  id: ID,
  carrier_code: 'GHN',
  status: 'ACTIVE',
  environment: 'SANDBOX',
  permission_profile: 'ACTION',
  ...over,
});
const complete: RecoveryInput = {
  warehouse_id: '00000000-0000-4000-8000-0000000000aa',
  recipient_province: 'Hà Nội',
  recipient_district: 'Ba Đình',
  recipient_ward: 'Phúc Xá',
};

test('AC-AVL-02-01: missing inputs are named by field, never by value', () => {
  assert.deepEqual(inputIssues(complete), []);
  const issues = inputIssues({
    warehouse_id: '',
    recipient_province: 'Hà Nội',
    recipient_district: '  ',
    recipient_ward: null,
  });
  assert.deepEqual(issues, [
    { field: 'sender_warehouse', code: 'REQUIRED' },
    { field: 'recipient_district', code: 'REQUIRED' },
    { field: 'recipient_ward', code: 'REQUIRED' },
  ]);
  assert.doesNotMatch(JSON.stringify(issues), /Hà Nội/);
  assert.deepEqual(inputIssues({ ...complete, warehouse_id: null })[0].field, 'sender_warehouse');
});

test('AC-AVL-02-02: each account follows the serviceability decision table', () => {
  const cases: [Partial<RecoveryAccount>, string, string | null, string[]][] = [
    [{}, 'CHECKABLE', null, []],
    // BR-AVL-02: an outage is UNKNOWN_ERROR with retry, never unsupported.
    [
      { status: 'DEGRADED' },
      'UNKNOWN_ERROR',
      'TEMPORARILY_UNAVAILABLE',
      ['RETRY', 'MANUAL_CARRIER'],
    ],
    [
      { status: 'TESTING' },
      'ACCOUNT_ACTION_REQUIRED',
      'ACCOUNT_NOT_VERIFIED',
      ['FIX_CONNECTION', 'MANUAL_CARRIER'],
    ],
    [
      { status: 'active', environment: null },
      'ACCOUNT_ACTION_REQUIRED',
      'ACCOUNT_NOT_VERIFIED',
      ['FIX_CONNECTION', 'MANUAL_CARRIER'],
    ],
    [
      { status: 'REVOKED' },
      'ACCOUNT_ACTION_REQUIRED',
      'ACCOUNT_INACTIVE',
      ['FIX_CONNECTION', 'MANUAL_CARRIER'],
    ],
    [{ permission_profile: 'OBSERVE' }, 'MANUAL_ONLY', 'OBSERVE_ONLY', ['MANUAL_CARRIER']],
    [
      { carrier_code: 'VIETTEL_POST' },
      'MANUAL_ONLY',
      'PARTNER_CONFIRMATION_REQUIRED',
      ['MANUAL_CARRIER'],
    ],
    [
      { carrier_code: 'JT', status: 'DEGRADED' },
      'MANUAL_ONLY',
      'PARTNER_CONFIRMATION_REQUIRED',
      ['MANUAL_CARRIER'],
    ],
  ];
  for (const [over, outcome, reason, actions] of cases) {
    const row = accountOutcome(account(over));
    assert.deepEqual(
      { outcome: row.outcome, reason: row.reason, actions: row.actions },
      { outcome, reason, actions },
      JSON.stringify(over)
    );
    assert.equal(row.account_id, ID);
  }
});

test('AC-AVL-02-03: no option keeps the draft and offers the manual carrier', () => {
  const ready = accountOutcome(account());
  const down = accountOutcome(account({ status: 'DEGRADED' }));
  const broken = accountOutcome(account({ status: 'EXPIRED' }));
  assert.deepEqual(recoveryActions([], [ready, down], true), {
    no_option: false,
    actions: ['RETRY', 'CHECK_OPTIONS'],
  });
  assert.deepEqual(recoveryActions([], [down, broken], true), {
    no_option: true,
    actions: ['RETRY', 'FIX_CONNECTION', 'KEEP_DRAFT', 'MANUAL_CARRIER'],
  });
  assert.deepEqual(recoveryActions([], [], true), {
    no_option: true,
    actions: ['CONNECT_CARRIER', 'KEEP_DRAFT', 'MANUAL_CARRIER'],
  });
  const missing = inputIssues({ ...complete, recipient_ward: null });
  assert.deepEqual(recoveryActions(missing, [ready], true), {
    no_option: true,
    actions: ['EDIT_INPUT', 'KEEP_DRAFT', 'MANUAL_CARRIER'],
  });
  // A read-only viewer is told what is missing but is not offered the edit.
  assert.deepEqual(recoveryActions(missing, [ready], false).actions, [
    'KEEP_DRAFT',
    'MANUAL_CARRIER',
  ]);
});

test('AC-AVL-02-05: an undecodable draft id becomes a fixed unknown id', () => {
  assert.equal(
    rewriteRecoveryPath('/api/v1/shipment-drafts/%FF/recovery'),
    '/api/v1/shipment-drafts/invalid/recovery'
  );
  assert.equal(
    rewriteRecoveryPath('http://h/API/V1/Shipment-Drafts/%E0%A4%A/Recovery/?x=1'),
    'http://h/API/V1/Shipment-Drafts/invalid/Recovery/?x=1'
  );
  for (const url of [`/api/v1/shipment-drafts/${ID}/recovery`, '/api/v1/shipment-drafts/%FF'])
    assert.equal(rewriteRecoveryPath(url), url);
});

import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodePlan, isCalendarDate } from '@/features/shipment-recovery/api';

// FEAT-AVL-02 Slice B (AC-AVL-02-08): strict decoding of getShipmentDraftRecovery.
const DRAFT = '5a0e7c1d-3b2f-4a6e-9c8d-7f6e5d4c3b2a';
const ACCOUNT = '7d0c1f8e-2a4b-4c6d-8e9f-0a1b2c3d4e5f';
const account = (extra: object = {}) => ({
  account_id: ACCOUNT,
  carrier_code: 'GHN',
  outcome: 'UNKNOWN_ERROR',
  reason: 'TEMPORARILY_UNAVAILABLE',
  actions: ['RETRY', 'MANUAL_CARRIER'],
  ...extra,
});
const envelope = (data: object = {}, meta: object = { correlation_id: 'corr-1' }) => ({
  data: {
    draft_id: DRAFT,
    draft_version: 3,
    evidence_date: '2026-11-28',
    no_option: true,
    actions: ['EDIT_INPUT', 'RETRY', 'KEEP_DRAFT', 'MANUAL_CARRIER'],
    editable: true,
    input_issues: [{ field: 'recipient_ward', code: 'REQUIRED' }],
    accounts: [account()],
    ...data,
  },
  meta,
});

test('accepts the closed envelope of the draft that was asked for', () => {
  const plan = decodePlan(envelope(), DRAFT.toUpperCase());
  assert.equal(plan?.draft_version, 3);
  assert.deepEqual(plan?.actions, ['EDIT_INPUT', 'RETRY', 'KEEP_DRAFT', 'MANUAL_CARRIER']);
  assert.ok(decodePlan(envelope({ accounts: [], input_issues: [] }), DRAFT));
});

test('rejects off-contract answers', () => {
  const bad: [string, unknown][] = [
    ['another draft', envelope({ draft_id: ACCOUNT })],
    ['extra data key', envelope({ recipient_ward: 'Phường 1' })],
    ['extra meta key', envelope({}, { correlation_id: 'c', page: 1 })],
    ['unsafe correlation', envelope({}, { correlation_id: 'a b' })],
    ['missing meta', { data: envelope().data }],
    ['version 0', envelope({ draft_version: 0 })],
    ['fractional version', envelope({ draft_version: 1.5 })],
    ['30 February', envelope({ evidence_date: '2026-02-30' })],
    ['date-time evidence', envelope({ evidence_date: '2026-11-28T00:00:00Z' })],
    ['unknown action', envelope({ actions: ['SHIP_NOW'] })],
    ['duplicate action', envelope({ actions: ['RETRY', 'RETRY'] })],
    ['actions out of order', envelope({ actions: ['MANUAL_CARRIER', 'KEEP_DRAFT'] })],
    ['string no_option', envelope({ no_option: 'true' })],
    [
      'issue value leaked',
      envelope({ input_issues: [{ field: 'recipient_ward', code: 'REQUIRED', value: 'x' }] }),
    ],
    ['unknown field', envelope({ input_issues: [{ field: 'weight', code: 'REQUIRED' }] })],
    ['unknown outcome', envelope({ accounts: [account({ outcome: 'AVAILABLE' })] })],
    ['unknown reason', envelope({ accounts: [account({ reason: 'ROUTE_REJECTED' })] })],
    [
      'edit after manual',
      envelope({ accounts: [account({ actions: ['MANUAL_CARRIER', 'EDIT_INPUT'] })] }),
    ],
    ['unknown carrier', envelope({ accounts: [account({ carrier_code: 'NINJAVAN' })] })],
    ['account label leaked', envelope({ accounts: [account({ label: 'Kho HN' })] })],
    [
      'account action order',
      envelope({ accounts: [account({ actions: ['MANUAL_CARRIER', 'RETRY'] })] }),
    ],
    ['bad account id', envelope({ accounts: [account({ account_id: 'acc-1' })] })],
    ['101 accounts', envelope({ accounts: Array.from({ length: 101 }, () => account()) })],
    ['not an object', null],
  ];
  for (const [name, body] of bad) assert.equal(decodePlan(body, DRAFT), null, name);
});

test('AC-AVL-02-07: accepts the live carrier answers of Slice A2', () => {
  const refused = account({
    outcome: 'UNSUPPORTED',
    reason: 'CARRIER_REJECTED',
    actions: ['EDIT_INPUT', 'MANUAL_CARRIER'],
  });
  const needsInput = account({
    account_id: DRAFT,
    outcome: 'INPUT_REQUIRED',
    reason: 'ADDRESS_LEVEL_REQUIRED',
    actions: ['MANUAL_CARRIER'],
  });
  const plan = decodePlan(
    envelope({
      input_issues: [],
      actions: ['EDIT_INPUT', 'KEEP_DRAFT', 'MANUAL_CARRIER'],
      accounts: [refused, needsInput],
    }),
    DRAFT
  );
  assert.deepEqual(
    plan?.accounts.map((a) => [a.outcome, a.reason]),
    [
      ['UNSUPPORTED', 'CARRIER_REJECTED'],
      ['INPUT_REQUIRED', 'ADDRESS_LEVEL_REQUIRED'],
    ]
  );
});

test('calendar dates are real days', () => {
  assert.ok(isCalendarDate('2028-02-29'));
  assert.ok(!isCalendarDate('2026-02-29'));
  assert.ok(!isCalendarDate('2026-13-01'));
});

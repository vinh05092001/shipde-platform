import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACCOUNT, command } from '../../e2e/shipment-create-fixtures';
import { ID } from '../../e2e/shipment-draft-fixtures';
import {
  decodeCommand,
  failureOf,
  type CreateFailure,
} from '@/features/shipment-create/create-api';
import {
  FAILURE_TEXT,
  failureText,
  keepsKey,
  panelOf,
  resumesOnOpen,
} from '@/features/shipment-create/create-outcome';
import {
  dropOtherCommandSessions,
  readCommand,
  writeCommand,
} from '@/features/shipment-create/create-store';

// FEAT-SHP-02 Slice B (AC-SHP-02-10, D17, D18): the screen lets a key go only when the API proved
// nothing was recorded, offers a new key only for a DRAFT it holds no command for, and keeps the
// sent key per session across a reload.
const body = { version: 3, carrier_account_id: ACCOUNT };
const frozen = { key: 'aaaaaaaa-bbbbbbbb', body };
const decoded = (s: Parameters<typeof command>[0], extra = {}) => {
  const c = decodeCommand(command(s, 3, extra).json, ID, body);
  assert.ok(c);
  return c;
};

test('a recorded quote refusal explains that the create was unsent and offers a new draft', () => {
  for (const failure_code of ['QUOTE_EXPIRED', 'QUOTE_ROUTE_UNSUPPORTED'] as const) {
    const failed = decoded('CREATE_FAILED', { failure_code });
    assert.equal(failed.next_action, 'CREATE_NEW_DRAFT');
    assert.match(FAILURE_TEXT[failure_code], /Chưa gửi yêu cầu tạo vận đơn/);
  }
});

class MemoryStorage {
  map = new Map<string, string>();
  refuse = false;
  get length() {
    return this.map.size;
  }
  key(i: number) {
    return [...this.map.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    if (this.refuse) throw new DOMException('full', 'QuotaExceededError');
    this.map.set(k, v);
  }
  removeItem(k: string) {
    this.map.delete(k);
  }
}

test('a key is let go only after a first send proved nothing was recorded', () => {
  const settled: CreateFailure[] = [
    'rejected',
    'account_not_usable',
    'stale',
    'exists',
    'key_conflict',
    'unsupported',
    'address_recipient',
    'address_pickup',
    'carrier_unavailable',
  ];
  const unknown: CreateFailure[] = ['unknown', 'unauthenticated', 'forbidden', 'not_found'];
  for (const k of settled) {
    assert.equal(keepsKey(k, false), false, k);
    assert.equal(keepsKey(k, true), true, `${k} on a resend`);
  }
  for (const k of unknown) assert.equal(keepsKey(k, false), true, k);
  assert.equal(keepsKey(null, false), true);
});

test('a new key is offered only for a DRAFT this tab holds no command for', () => {
  assert.equal(panelOf('DRAFT', null, null), 'send');
  assert.equal(panelOf('DRAFT', null, frozen), 'check');
  for (const s of ['CREATING', 'CREATE_OUTCOME_UNKNOWN'] as const)
    assert.equal(panelOf(s, null, null), 'blocked');
  for (const s of ['CREATED', 'CREATE_FAILED', 'DISCARDED'] as const)
    assert.equal(panelOf(s, null, null), 'none');
  assert.equal(panelOf('CREATED', decoded('CREATED'), frozen), 'created');
  assert.equal(panelOf('CREATE_FAILED', decoded('CREATE_FAILED'), frozen), 'failed');
  assert.equal(panelOf('CREATING', decoded('CREATING'), frozen), 'check');
  assert.equal(
    panelOf('CREATE_OUTCOME_UNKNOWN', decoded('CREATE_OUTCOME_UNKNOWN'), frozen),
    'check'
  );
  const manual = decoded('CREATE_OUTCOME_UNKNOWN', { next_action: 'MANUAL_RECONCILIATION' });
  assert.equal(panelOf('CREATE_OUTCOME_UNKNOWN', manual, frozen), 'manual');
  // Even a DRAFT read never offers a new key while a command answer is on screen.
  assert.notEqual(panelOf('DRAFT', decoded('CREATE_OUTCOME_UNKNOWN'), frozen), 'send');
});

test('a reopened tab asks again unpressed only for a claimed draft it holds the key of', () => {
  for (const s of ['CREATING', 'CREATE_OUTCOME_UNKNOWN', 'CREATED', 'CREATE_FAILED'] as const)
    assert.equal(resumesOnOpen(s, null, frozen), true, s);
  // A DRAFT could still be booked by this key: the resend waits for a press.
  assert.equal(resumesOnOpen('DRAFT', null, frozen), false);
  assert.equal(resumesOnOpen('CREATING', null, null), false);
  assert.equal(resumesOnOpen('CREATING', decoded('CREATING'), frozen), false);
});

test('the sent key survives a reload in the same session only, and a refused write is reported', () => {
  const store = new MemoryStorage() as unknown as Storage & MemoryStorage;
  assert.equal(writeCommand('tok-a', ID, frozen, store), true);
  assert.deepEqual(readCommand('tok-a', ID.toUpperCase(), store), frozen);
  const selected = {
    ...frozen,
    body: { ...frozen.body, quote_snapshot_id: '11111111-1111-4111-8111-111111111111' },
  };
  assert.equal(writeCommand('tok-a', ID, selected, store), true);
  assert.deepEqual(readCommand('tok-a', ID, store), selected);
  assert.equal(readCommand('tok-b', ID, store), null);
  dropOtherCommandSessions('tok-b', store);
  assert.equal(readCommand('tok-a', ID, store), null);
  store.refuse = true;
  assert.equal(writeCommand('tok-a', ID, frozen, store), false);
  store.refuse = false;
  writeCommand('tok-a', ID, frozen, store);
  const k = [...store.map.keys()][0];
  store.map.set(k, JSON.stringify({ ...frozen, extra: 1 }));
  assert.equal(readCommand('tok-a', ID, store), null);
  assert.equal(store.map.size, 0);
  writeCommand('tok-a', ID, frozen, store);
  dropOtherCommandSessions(null, store);
  assert.equal(store.map.size, 0);
});

test('an unmapped address names the side to fix instead of blaming the carrier', () => {
  const body = (field: string) => ({
    error: { code: 'CARRIER_ADDRESS_NOT_MAPPED', fields: [{ field, code: 'NOT_CONFIRMED' }] },
  });
  const recipient = failureOf(422, body('recipient_address'), 'c1');
  assert.equal(recipient.kind, 'address_recipient');
  assert.match(failureText(recipient.kind, false, null), /Địa chỉ người nhận chưa được xác nhận/);
  assert.equal(failureOf(422, body('pickup_address.ward'), 'c2').kind, 'address_pickup');
  assert.equal(
    failureOf(422, { error: { code: 'CARRIER_UNSUPPORTED' } }, 'c3').kind,
    'unsupported'
  );
});

import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DraftPatch } from '@/features/shipment-drafts/draft-api';
import { valuesOf } from '@/features/shipment-drafts/draft-form';
import {
  dropOtherSessions,
  readFrozen,
  sessionKey,
  writeFrozen,
} from '@/features/shipment-drafts/frozen-store';

// FEAT-SHP-01 Slice B (D12e, review round 3): a frozen PATCH survives a page reload in the same tab
// and session, never under another session, and a malformed entry is dropped.
const ID = '7d0c1f8e-2a4b-4c6d-8e9f-0a1b2c3d4e5f';
const patch: DraftPatch = { version: 3, cod_vnd: 1 };
const values = {
  ...valuesOf({
    weight_gram: 500,
    length_cm: null,
    width_cm: null,
    height_cm: null,
    declared_value_vnd: 300000,
    cod_vnd: 250000,
    fee_payer: 'RECIPIENT',
    note: null,
  }),
  cod_vnd: '1',
};

/** A Storage over a Map, as sessionStorage behaves in one tab. */
function memory(): Storage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
  };
}

test('a frozen save is read back exactly, for its session and draft only', () => {
  const store = memory();
  writeFrozen('tok-1', ID, { patch, values }, store);
  assert.deepEqual(readFrozen('tok-1', ID, store), { patch, values });
  assert.deepEqual(readFrozen('tok-1', ID.toUpperCase(), store), { patch, values });
  assert.equal(readFrozen('tok-2', ID, store), null);
  assert.equal(readFrozen('tok-1', '00000000-0000-4000-8000-000000000000', store), null);
  // The token itself is never stored.
  assert.ok([...store.map.keys(), ...store.map.values()].every((t) => !t.includes('tok-1')));
  writeFrozen('tok-1', ID, null, store);
  assert.equal(readFrozen('tok-1', ID, store), null);
  assert.equal(store.map.size, 0);
});

test('another sign-in drops the entries of every other session; sign-out drops all', () => {
  const store = memory();
  writeFrozen('tok-1', ID, { patch, values }, store);
  writeFrozen('tok-2', ID, { patch, values }, store);
  store.setItem('unrelated', 'x');
  dropOtherSessions('tok-2', store);
  assert.equal(readFrozen('tok-1', ID, store), null);
  assert.deepEqual(readFrozen('tok-2', ID, store), { patch, values });
  dropOtherSessions(null, store);
  assert.deepEqual([...store.map.keys()], ['unrelated']);
  assert.notEqual(sessionKey('tok-1'), sessionKey('tok-2'));
});

test('a malformed entry is dropped, never restored', () => {
  const bad: unknown[] = [
    'not json',
    null,
    [],
    { patch },
    { patch, values, extra: 1 },
    { patch: { version: 3 }, values },
    { patch: { version: 0, cod_vnd: 1 }, values },
    { patch: { version: 3, cod_vnd: 1.5 }, values },
    { patch: { version: 3, cod_vnd: -1 }, values },
    { patch: { version: 3, fee_payer: 'NOBODY' }, values },
    { patch: { version: 3, note: '' }, values },
    { patch: { version: 3, status: 'DRAFT' }, values },
    { patch, values: { ...values, cod_vnd: 1 } },
    { patch, values: { ...values, extra: '' } },
  ];
  for (const entry of bad) {
    const store = memory();
    writeFrozen('tok-1', ID, { patch, values }, store);
    const [key] = store.map.keys();
    store.setItem(key, typeof entry === 'string' ? entry : JSON.stringify(entry));
    assert.equal(readFrozen('tok-1', ID, store), null, JSON.stringify(entry));
    assert.equal(store.map.size, 0, `dropped: ${JSON.stringify(entry)}`);
  }
});

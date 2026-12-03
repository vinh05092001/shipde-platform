import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DraftPatch } from '@/features/shipment-drafts/draft-api';
import { valuesOf } from '@/features/shipment-drafts/draft-form';
import {
  dropOtherSessions,
  persist,
  readSaved,
  sessionKey,
  type StoredSave,
  writeSaved,
} from '@/features/shipment-drafts/frozen-store';
import { restored } from '@/features/shipment-drafts/useDraftEditor';

// FEAT-SHP-01 Slice B (D13e, review round 3): a frozen PATCH survives a page reload in the same tab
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
const frozen = { kind: 'frozen' as const, patch, values };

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
  writeSaved('tok-1', ID, frozen, store);
  assert.deepEqual(readSaved('tok-1', ID, store), frozen);
  assert.deepEqual(readSaved('tok-1', ID.toUpperCase(), store), frozen);
  assert.equal(readSaved('tok-2', ID, store), null);
  assert.equal(readSaved('tok-1', '00000000-0000-4000-8000-000000000000', store), null);
  // The token itself is never stored.
  assert.ok([...store.map.keys(), ...store.map.values()].every((t) => !t.includes('tok-1')));
  writeSaved('tok-1', ID, null, store);
  assert.equal(readSaved('tok-1', ID, store), null);
  assert.equal(store.map.size, 0);
});

test('another sign-in drops the entries of every other session; sign-out drops all', () => {
  const store = memory();
  writeSaved('tok-1', ID, frozen, store);
  writeSaved('tok-2', ID, frozen, store);
  store.setItem('unrelated', 'x');
  dropOtherSessions('tok-2', store);
  assert.equal(readSaved('tok-1', ID, store), null);
  assert.deepEqual(readSaved('tok-2', ID, store), frozen);
  dropOtherSessions(null, store);
  assert.deepEqual([...store.map.keys()], ['unrelated']);
  assert.notEqual(sessionKey('tok-1'), sessionKey('tok-2'));
});

test('a malformed entry is dropped, never restored', () => {
  const bad: unknown[] = [
    'not json',
    null,
    [],
    { patch, values },
    { kind: 'frozen', patch },
    { ...frozen, extra: 1 },
    { kind: 'other', patch, values },
    { kind: 'unsure', patch },
    { ...frozen, patch: { version: 3 } },
    { ...frozen, patch: { version: 0, cod_vnd: 1 } },
    { ...frozen, patch: { version: '3', cod_vnd: 1 } },
    { ...frozen, patch: { version: 3, cod_vnd: 1.5 } },
    { ...frozen, patch: { version: 3, cod_vnd: -1 } },
    { ...frozen, patch: { version: 3, fee_payer: 'NOBODY' } },
    { ...frozen, patch: { version: 3, note: '' } },
    { ...frozen, patch: { version: 3, status: 'DRAFT' } },
    { ...frozen, values: { ...values, cod_vnd: 1 } },
    { ...frozen, values: { ...values, extra: '' } },
    // Review round 4 (D13c): only a PATCH the editor's builder could have made from the values.
    { ...frozen, patch: { version: 1, length_cm: 10 } },
    { ...frozen, patch: { version: 3, length_cm: null, width_cm: null } },
    { ...frozen, patch: { version: 3, cod_vnd: 2 } },
    { ...frozen, patch: { version: 3, cod_vnd: 1, weight_gram: 600 } },
    { ...frozen, values: { ...values, weight_gram: 'abc' } },
    { ...frozen, values: { ...values, length_cm: '10' } },
  ];
  for (const entry of bad) {
    const store = memory();
    writeSaved('tok-1', ID, frozen, store);
    const [key] = store.map.keys();
    store.setItem(key, typeof entry === 'string' ? entry : JSON.stringify(entry));
    assert.equal(readSaved('tok-1', ID, store), null, JSON.stringify(entry));
    assert.equal(store.map.size, 0, `dropped: ${JSON.stringify(entry)}`);
  }
});

test('a dimensions triple built from the values, and "outcome unknown" alone, read back', () => {
  const store = memory();
  const sized = { ...values, length_cm: '10', width_cm: '20', height_cm: '30' };
  const triple = {
    kind: 'frozen' as const,
    patch: { version: 3, length_cm: 10, width_cm: 20, height_cm: 30 },
    values: sized,
  };
  assert.equal(writeSaved('tok-1', ID, triple, store), true);
  assert.deepEqual(readSaved('tok-1', ID, store), triple);
  assert.equal(writeSaved('tok-1', ID, { kind: 'unsure' }, store), true);
  assert.deepEqual(readSaved('tok-1', ID, store), { kind: 'unsure' });
});

test('a write that storage refuses reports failure, so the PATCH is not sent', () => {
  const full = memory();
  full.setItem = () => {
    throw new DOMException('full', 'QuotaExceededError');
  };
  assert.equal(writeSaved('tok-1', ID, frozen, full), false);
  assert.equal(writeSaved('tok-1', ID, frozen, null), false);
  assert.equal(writeSaved('tok-1', ID, frozen, memory()), true);
});

// Review round 5 (D13e): every write that settles a frozen PATCH fails toward the safer state. For
// each transition and each way storage can refuse, a reload of this tab never finds a PATCH that
// memory already settled; when the key cannot be cleared at all the editor is stranded (locked).
test('write failure x transition: a reload never re-offers a settled PATCH', () => {
  const unsure: StoredSave = { kind: 'unsure' };
  const transitions: { name: string; from: StoredSave | null; to: StoredSave | null }[] = [
    { name: 'frozen -> unsure (retry answered 409)', from: frozen, to: unsure },
    { name: 'frozen -> none (saved, 400, discard)', from: frozen, to: null },
    { name: 'unsure -> none (successful read)', from: unsure, to: null },
    { name: 'none -> frozen (preflight)', from: null, to: frozen },
  ];
  const failures = ['none', 'setItem', 'removeItem', 'both'] as const;
  for (const t of transitions)
    for (const fail of failures) {
      const store = memory();
      if (t.from) writeSaved('tok-1', ID, t.from, store);
      if (fail === 'setItem' || fail === 'both')
        store.setItem = () => {
          throw new DOMException('full', 'QuotaExceededError');
        };
      if (fail === 'removeItem' || fail === 'both')
        store.removeItem = () => {
          throw new DOMException('blocked', 'SecurityError');
        };
      const out = persist('tok-1', ID, t.to, t.from?.kind === 'frozen', store);
      const reload = restored('tok-1', ID, store);
      const label = `${t.name}, ${fail} fails`;
      if (t.to?.kind === 'frozen') {
        // A refused preflight is handled by send(): nothing leaves.
        assert.equal(out.stranded, false, label);
        continue;
      }
      // Never a settled PATCH on reload, unless the tab is stranded (locked, no retry offered).
      if (reload.frozen) assert.equal(out.stranded, true, label);
      else assert.equal(out.stranded, false, label);
      assert.equal(out.frozenKept, reload.frozen !== null, label);
      // Stranded only when the frozen entry truly could not be made unusable.
      const stuck =
        t.from?.kind === 'frozen' &&
        (t.to ? fail === 'both' : fail !== 'none' && fail !== 'setItem');
      assert.equal(out.stranded, stuck, label);
      // An "unsure" that a failed removal left behind is the safer state: kept, not stranded.
      if (t.from?.kind === 'unsure' && fail !== 'none' && fail !== 'setItem')
        assert.equal(reload.unsure, true, label);
    }
});

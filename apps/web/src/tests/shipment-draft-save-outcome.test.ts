import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { DraftError, saveDraft, type DraftPatch } from '@/features/shipment-drafts/draft-api';
import { valuesOf } from '@/features/shipment-drafts/draft-form';
import { storedOf, writeSaved } from '@/features/shipment-drafts/frozen-store';
import { afterRead, afterSave } from '@/features/shipment-drafts/save-outcome';
import { restored, type EditorState } from '@/features/shipment-drafts/useDraftEditor';

// FEAT-SHP-01 Slice B (D13 c-e): every PATCH answer class, through the real decoder, for a first
// attempt and for a retried frozen PATCH. A retried PATCH answered with any 409 never unlocks.
const ID = '7d0c1f8e-2a4b-4c6d-8e9f-0a1b2c3d4e5f';
const USER = '11111111-2222-4333-8444-555555555555';
const draftAt = (version: number) => ({
  id: ID,
  source_order_id: USER,
  status: 'DRAFT' as const,
  version,
  weight_gram: 500,
  length_cm: null,
  width_cm: null,
  height_cm: null,
  declared_value_vnd: 300000,
  cod_vnd: 250000,
  fee_payer: 'RECIPIENT' as const,
  note: null,
  created_by: USER,
  created_at: '2026-12-03T02:15:00.000Z',
  updated_by: USER,
  updated_at: '2026-12-03T03:15:00.000Z',
});
const ok = (version: number) => ({ data: draftAt(version), meta: { correlation_id: 'c-1' } });
const fail = (code: string, extra: object = {}) => ({
  error: { code, message: 'x', ...extra },
  meta: { correlation_id: 'c-1' },
});
const patch: DraftPatch = { version: 3, cod_vnd: 1 };

/** The editor while `patch` is being sent (what `send` sets before the answer). */
function sending(): EditorState {
  const draft = draftAt(3);
  return {
    draft,
    values: { ...valuesOf(draft), cod_vnd: '1' },
    loadError: null,
    loading: false,
    saving: true,
    problems: {},
    saveError: null,
    frozen: patch,
    reloadOnly: false,
    unsure: true,
    locked: false,
    stranded: false,
    notice: null,
    revision: 1,
  };
}

/** One PATCH over a stubbed fetch; `null` status means the connection was lost. */
async function answer(status: number | null, body: unknown, retried: boolean) {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => {
    if (status === null) throw new TypeError('network');
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  try {
    const result = await saveDraft('t', ID, patch, new AbortController().signal, () => {}).catch(
      (e: unknown) => (e instanceof DraftError ? e : new DraftError('unavailable', null))
    );
    return afterSave(sending(), patch, result, retried);
  } finally {
    globalThis.fetch = real;
  }
}

type Expect = 'saved' | 'settled' | 'frozen' | 'reload-only';
/** Status class, answer, then the expected editor for a first attempt and for a retry. */
const ROWS: [string, number | null, unknown, Expect, Expect][] = [
  ['2xx, version + 1 of the same draft', 200, ok(4), 'saved', 'saved'],
  ['2xx not version + 1', 200, ok(5), 'frozen', 'frozen'],
  ['2xx undecodable', 200, { data: {} }, 'frozen', 'frozen'],
  ['400', 400, fail('VALIDATION_FAILED', { fields: [{ field: 'cod_vnd' }] }), 'settled', 'settled'],
  [
    '409 VERSION_CONFLICT',
    409,
    fail('VERSION_CONFLICT', { current_version: 5 }),
    'settled',
    'reload-only',
  ],
  ['409 SHIPMENT_NOT_EDITABLE', 409, fail('SHIPMENT_NOT_EDITABLE'), 'reload-only', 'reload-only'],
  ['409 another code', 409, fail('SOMETHING_ELSE'), 'settled', 'reload-only'],
  ['409 unreadable body', 409, 'not json', 'settled', 'reload-only'],
  ['401', 401, fail('UNAUTHENTICATED'), 'frozen', 'frozen'],
  ['403', 403, fail('FORBIDDEN'), 'frozen', 'frozen'],
  ['404', 404, fail('NOT_FOUND'), 'frozen', 'frozen'],
  ['500', 500, fail('INTERNAL'), 'frozen', 'frozen'],
  ['503', 503, fail('SERVICE_UNAVAILABLE'), 'frozen', 'frozen'],
  ['no answer', null, null, 'frozen', 'frozen'],
];

function check(s: EditorState, expected: Expect, retried: boolean, label: string) {
  assert.equal(s.saving, false, label);
  const shape = {
    version: s.draft?.version,
    frozen: s.frozen,
    reloadOnly: s.reloadOnly,
    // The form accepts input and Save only when neither a frozen PATCH nor a reload lock holds it.
    editable: s.frozen === null && !s.reloadOnly,
  };
  const want = {
    saved: { version: 4, frozen: null, reloadOnly: false, editable: true },
    settled: { version: 3, frozen: null, reloadOnly: false, editable: true },
    frozen: { version: 3, frozen: patch, reloadOnly: false, editable: false },
    'reload-only': { version: 3, frozen: null, reloadOnly: true, editable: false },
  }[expected];
  assert.deepEqual(shape, want, label);
  assert.equal(s.saveError === null, expected === 'saved', `${label}: saveError`);
  // Round 3: while an earlier save may be stored (a frozen PATCH, or a retry answered 409), no
  // message may say the data is unchanged; a 400 proves neither attempt was stored.
  const unsure = expected === 'frozen' || (expected === 'reload-only' && retried);
  assert.equal(s.unsure, unsure, `${label}: unsure`);
}

for (const [label, status, body, first, retry] of ROWS) {
  test(`PATCH answered ${label}, first attempt: ${first}`, async () => {
    check(await answer(status, body, false), first, false, `${label} (first)`);
  });
  test(`PATCH answered ${label}, retried frozen PATCH: ${retry}`, async () => {
    check(await answer(status, body, true), retry, true, `${label} (retry)`);
  });
}

/** A Storage over a Map, as sessionStorage behaves in one tab. */
function memory(): Storage {
  const map = new Map<string, string>();
  return {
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

/**
 * Review round 4 (D13e state audit): what the operator sees and can send after a page reload.
 * `frozen` with its typed values and `unsure` are restored as they were; nothing else decides
 * recovery. After the reload's first read succeeds the editor is exactly what the pre-reload editor
 * allows next: a frozen PATCH stays frozen (retry or discard only); anything else is what a fresh
 * read gives, which is also the only action a reload-only lock offers.
 */
const recovery = (s: EditorState) => ({
  frozen: s.frozen,
  frozenValues: s.frozen ? s.values : null,
  unsure: s.unsure,
});
const afterward = (s: EditorState) => ({
  ...recovery(s),
  values: s.values,
  reloadOnly: s.reloadOnly,
  editable: s.frozen === null && !s.reloadOnly && s.draft !== null,
});

for (const [label, status, body] of ROWS) {
  for (const retried of [false, true]) {
    test(`PATCH answered ${label}, ${retried ? 'retry' : 'first attempt'}: a page reload restores recovery`, async () => {
      const before = await answer(status, body, retried);
      const store = memory();
      // What the editor's storage effect writes for this state.
      assert.equal(writeSaved('t', ID, storedOf(before), store), true);
      const after = restored('t', ID, store);
      // Before any read, and if the first read fails, the same recovery fields hold.
      assert.deepEqual(recovery(after), recovery(before), label);
      const current = draftAt(5);
      const next = before.frozen ? before : afterRead(before, current, 'fresh');
      assert.deepEqual(
        afterward(afterRead(after, current, 'open')),
        afterward({ ...next, draft: current }),
        label
      );
    });
  }
}

/**
 * Merge review m1 (D12d, D13d): a read whose status is not DRAFT is final for editing. Every status
 * × read mode × editor before the read: a non-DRAFT read shows exactly the saved version (typed
 * values never merged, a frozen or reload-only save ended, no "save again" notice); a DRAFT read
 * keeps the D13 d-e behaviour.
 */
const STATUSES = [
  'DRAFT',
  'CREATING',
  'CREATED',
  'CREATE_FAILED',
  'CREATE_OUTCOME_UNKNOWN',
  'DISCARDED',
] as const;
const typed = (s: EditorState) => ({
  ...s,
  values: { ...valuesOf(draftAt(3)), cod_vnd: '300000' },
});
const BEFORE: [string, () => EditorState][] = [
  ['typing', () => typed({ ...sending(), saving: false, frozen: null, unsure: false })],
  [
    '409 conflict',
    () =>
      typed({
        ...sending(),
        saving: false,
        frozen: null,
        unsure: false,
        saveError: new DraftError('conflict', null, [], 4),
      }),
  ],
  ['frozen', () => typed({ ...sending(), saving: false })],
  ['reload-only', () => typed({ ...sending(), saving: false, frozen: null, reloadOnly: true })],
];

for (const status of STATUSES) {
  for (const mode of ['merge', 'fresh', 'open'] as const) {
    for (const [label, make] of BEFORE) {
      test(`read ${status} (${mode}) after ${label}`, () => {
        const before = make();
        const fresh = { ...draftAt(4), cod_vnd: 400000, status };
        const next = afterRead(before, fresh, mode);
        const shown = { cod: next.values?.cod_vnd, notice: next.notice?.kind ?? null };
        if (status !== 'DRAFT') {
          assert.deepEqual(shown, { cod: '400000', notice: null });
          assert.deepEqual(next.values, valuesOf(fresh));
          assert.equal(next.draft, fresh);
          assert.deepEqual(
            [next.frozen, next.reloadOnly, next.unsure, next.saveError],
            [null, false, false, null]
          );
          return;
        }
        const held = before.frozen !== null && mode !== 'fresh';
        const want =
          mode === 'merge' && !before.frozen && !before.reloadOnly
            ? { cod: '300000', notice: 'reloaded' }
            : held
              ? { cod: '300000', notice: null }
              : { cod: mode === 'merge' ? '300000' : '400000', notice: null };
        assert.deepEqual(shown, want);
      });
    }
  }
}

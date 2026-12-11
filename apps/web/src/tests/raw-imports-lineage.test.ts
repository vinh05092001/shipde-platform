import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  fetchLineage,
  isLineageView,
  supersedeRawImport,
} from '@/features/raw-imports/raw-import-lineage';
import { RawImportApiError } from '@/features/raw-imports/raw-imports-api';

// FEAT-IMP-01 Slice B3 (D26, D27): the lineage read, its strict decode and the replace command.
const storage = new Map<string, string>([['shipde_session_ref', 'session-token']]);
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => storage.get(k) ?? null },
  window: { localStorage: { getItem: (k: string) => storage.get(k) ?? null } },
});

const SECRET = 'internal detail: chain row 42 on db-host-3';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const USER = '11111111-1111-4111-8111-111111111111';

/** A chain of files 1..n, viewed from file `viewed`. */
function view(n: number, viewed: number) {
  const revisions = Array.from({ length: n }, (_, i) => ({
    raw_import_id: id(i + 1),
    revision: i + 1,
    supersedes_raw_import_id: i === 0 ? null : id(i),
    superseded_by_raw_import_id: i === n - 1 ? null : id(i + 2),
    linked_by_user_id: i === 0 ? null : USER,
    linked_at: i === 0 ? null : `2026-12-0${i + 1}T03:00:00.000Z`,
  }));
  return {
    raw_import_id: id(viewed),
    revision: viewed,
    is_current: viewed === n,
    lineage: {
      lineage_id: id(1),
      source_type: 'CARRIER_STATEMENT',
      current_raw_import_id: id(n),
      revisions,
    },
  };
}

type Seen = { url: URL; init: RequestInit };
let seen: Seen[] = [];
function answer(status: number, body: unknown, headers: Record<string, string> = {}) {
  globalThis.fetch = (async (input: string, init: RequestInit) => {
    seen.push({ url: new URL(input), init });
    return new Response(body === null ? null : JSON.stringify(body), { status, headers });
  }) as unknown as typeof fetch;
}
const ok = (data: unknown) => ({ data, meta: { correlation_id: 'corr-ok' } });
const failure = (status: number, code: string) => ({
  error: { code, message: SECRET, retryable: status >= 500, fields: [] },
  meta: { correlation_id: `corr-${status}` },
});
const rejected = (promise: Promise<unknown>) =>
  promise.then(
    () => assert.fail('resolved'),
    (e: unknown) => e as RawImportApiError
  );

beforeEach(() => {
  seen = [];
});

test('AC-IMP-01-25: bearer GET of /lineage; a three-revision chain decodes from every file', async () => {
  answer(200, ok(view(3, 2)));
  const got = await fetchLineage('session-token', id(2), new AbortController().signal);
  const { url, init } = seen[0];
  assert.equal(url.pathname, `/api/v1/raw-imports/${id(2)}/lineage`);
  assert.equal(init.method, undefined);
  assert.equal((init.headers as Record<string, string>).Authorization, 'Bearer session-token');
  assert.equal(got.revision, 2);
  assert.equal(got.is_current, false);
  assert.equal(got.lineage.revisions.length, 3);
  for (const viewed of [1, 2, 3]) assert.equal(isLineageView(view(3, viewed), id(viewed)), true);
});

test('AC-IMP-01-25: one off-contract detail fails the whole history', async () => {
  const gap = view(3, 1);
  gap.lineage.revisions[1].revision = 5;
  const extra = view(2, 2) as Record<string, unknown>;
  extra.storage_path = 'raw-imports/m1/x.csv';
  const wrongCurrent = view(3, 3);
  wrongCurrent.lineage.current_raw_import_id = id(2);
  const notCurrent = view(3, 3);
  notCurrent.is_current = false;
  const brokenLink = view(3, 3);
  brokenLink.lineage.revisions[2].supersedes_raw_import_id = id(1);
  const linkedFirst = view(2, 2);
  linkedFirst.lineage.revisions[0].linked_at = '2026-12-01T03:00:00.000Z';
  for (const bad of [gap, extra, wrongCurrent, notCurrent, brokenLink, linkedFirst])
    assert.equal(isLineageView(bad, String(bad.raw_import_id)), false);
  assert.equal(isLineageView(view(3, 3), id(2)), false);
  answer(200, ok(gap), { 'x-correlation-id': 'h1' });
  const error = await rejected(fetchLineage('session-token', id(1), new AbortController().signal));
  assert.equal(error.kind, 'unavailable');
  assert.equal(error.correlationId, 'corr-ok');
});

test('AC-IMP-01-26: replace sends exactly the replacement id; 201 new link, 200 replay', async () => {
  answer(201, ok({ ...view(2, 2), replayed: false }));
  const created = await supersedeRawImport('session-token', id(1), id(2));
  const { url, init } = seen[0];
  assert.equal(url.pathname, `/api/v1/raw-imports/${id(1)}/supersede`);
  assert.equal(init.method, 'POST');
  assert.equal((init.headers as Record<string, string>)['Content-Type'], 'application/json');
  assert.equal(init.body, JSON.stringify({ replacement_raw_import_id: id(2) }));
  assert.deepEqual(created, { view: view(2, 2), replayed: false });
  answer(200, ok({ ...view(2, 2), replayed: true }));
  assert.equal((await supersedeRawImport('session-token', id(1), id(2))).replayed, true);
  // A replay after the chain moved on (B was later replaced by C) is still a valid replay.
  answer(200, ok({ ...view(3, 2), replayed: true }));
  const stale = await supersedeRawImport('session-token', id(1), id(2));
  assert.equal(stale.replayed, true);
  assert.equal(stale.view.is_current, false);
});

test('AC-IMP-01-27: refusals map to fixed kinds; an off-contract 2xx claims no success', async () => {
  const cases: [number, unknown, string][] = [
    [409, failure(409, 'RAW_IMPORT_SOURCE_TYPE_MISMATCH'), 'type-mismatch'],
    [409, failure(409, 'RAW_IMPORT_ALREADY_SUPERSEDED'), 'already-superseded'],
    [409, failure(409, 'RAW_IMPORT_ALREADY_IN_LINEAGE'), 'already-in-lineage'],
    [409, failure(409, 'RAW_IMPORT_LINEAGE_FULL'), 'lineage-full'],
    [409, failure(409, 'RAW_IMPORT_LINEAGE_CONFLICT'), 'lineage-conflict'],
    [409, failure(409, 'toString'), 'unavailable'],
    [404, failure(404, 'RAW_IMPORT_NOT_FOUND'), 'not-found'],
    [400, failure(400, 'VALIDATION_ERROR'), 'validation'],
    [403, failure(403, 'FORBIDDEN'), 'forbidden'],
    [401, failure(401, 'SESSION_INVALID'), 'session'],
    [503, failure(503, 'SERVICE_UNAVAILABLE'), 'unavailable'],
    [201, ok({ ...view(2, 2), replayed: true }), 'unconfirmed'],
    [201, ok({ ...view(2, 1), replayed: false }), 'unconfirmed'],
    [202, ok({ ...view(2, 2), replayed: false }), 'unconfirmed'],
  ];
  for (const [status, body, kind] of cases) {
    answer(status, body);
    const error = await rejected(supersedeRawImport('session-token', id(1), id(2)));
    assert.equal(error.kind, kind, `${status} ${JSON.stringify(body).slice(0, 60)}`);
    assert.ok(!error.message.includes(SECRET));
    assert.ok(error.correlationId.length > 0);
  }
  globalThis.fetch = (async () => {
    throw new TypeError('network down');
  }) as unknown as typeof fetch;
  assert.equal(
    (await rejected(supersedeRawImport('session-token', id(1), id(2)))).kind,
    'unavailable'
  );
});

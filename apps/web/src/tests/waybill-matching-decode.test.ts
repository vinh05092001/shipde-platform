import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  decodeMatch,
  failureOf,
  MatchError,
  runStatementMatch,
} from '@/features/waybill-matching/api';

// FEAT-MAT-01 Slice B: strict decoding of matchCarrierStatementWaybills (D16) and the failure kind
// of every answer (D18). The browser journeys are in e2e/waybill-matching.interactions.spec.ts.
const IMPORT = 'aaaaaaaa-0000-4000-8000-000000000001';
const data = (over: Record<string, unknown> = {}) => ({
  import_id: IMPORT,
  carrier_account_id: 'bbbbbbbb-0000-4000-8000-000000000002',
  normalization_version: 1,
  line_count: 5,
  counts: { MATCHED: 3, NO_MATCH: 1, AMBIGUOUS: 1 },
  matched_by: 'cccccccc-0000-4000-8000-000000000003',
  matched_at: '2026-12-04T03:00:00.000Z',
  ...over,
});
const body = (over: Record<string, unknown> = {}) => ({
  data: data(over),
  meta: { correlation_id: 'corr-1' },
});

test('AC-MAT-01-12: a closed answer for the sent import decodes', () => {
  assert.deepEqual(decodeMatch(body(), IMPORT), data());
  assert.deepEqual(decodeMatch(body(), IMPORT.toUpperCase()), data());
});

test('AC-MAT-01-13: an off-contract answer never decodes', () => {
  const broken: unknown[] = [
    null,
    { data: data() },
    { ...body(), extra: 1 },
    body({ import_id: 'aaaaaaaa-0000-4000-8000-000000000009' }),
    body({ counts: { MATCHED: 3, NO_MATCH: 1, AMBIGUOUS: 0 } }),
    body({ counts: { MATCHED: 5, NO_MATCH: 0 } }),
    body({ counts: { MATCHED: 5, NO_MATCH: 0, AMBIGUOUS: 0, OTHER: 0 } }),
    body({ counts: { MATCHED: 6, NO_MATCH: -1, AMBIGUOUS: 0 } }),
    body({ counts: { MATCHED: 2.5, NO_MATCH: 1.5, AMBIGUOUS: 1 } }),
    body({ line_count: 0, counts: { MATCHED: 0, NO_MATCH: 0, AMBIGUOUS: 0 } }),
    body({ normalization_version: 0 }),
    body({ matched_by: 'someone' }),
    body({ matched_at: '2026-02-30T00:00:00Z' }),
    body({ waybill: 'GHN1' }),
    { data: data(), meta: { correlation_id: 'c', page: 1 } },
  ];
  for (const b of broken) assert.equal(decodeMatch(b, IMPORT), null, JSON.stringify(b));
});

test('AC-MAT-01-14: each failure status maps to its own kind', () => {
  const err = (code: string) => ({ error: { code, message: 'server text' } });
  const kind = (status: number, b: unknown = null) => failureOf(status, b, 'c').kind;
  assert.equal(kind(401), 'expired');
  assert.equal(kind(403), 'forbidden');
  assert.equal(kind(404), 'not_found');
  assert.equal(kind(409, err('IMPORT_NOT_STAGED')), 'not_staged');
  assert.equal(kind(409, err('CONFLICT')), 'busy');
  assert.equal(kind(409, err('OTHER')), 'unknown');
  assert.equal(kind(400, err('VALIDATION_ERROR')), 'unknown');
  assert.equal(kind(500), 'unknown');
  assert.equal(failureOf(404, null, 'corr-9').correlationId, 'corr-9');
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const reply = (status: number, json: unknown, headers: Record<string, string> = {}) => {
  const sent: RequestInit[] = [];
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    sent.push(init);
    return new Response(JSON.stringify(json), { status, headers });
  }) as typeof fetch;
  return sent;
};
const run = () => runStatementMatch('tok', IMPORT, () => {}, new AbortController().signal);

test('AC-MAT-01-12: 201 is a fresh run, 200 the stored result; the POST has no body', async () => {
  const sent = reply(201, body());
  const fresh = await run();
  assert.equal(fresh.created, true);
  assert.equal(fresh.correlationId, 'corr-1');
  assert.equal(sent[0].method, 'POST');
  assert.equal(sent[0].body, undefined);
  reply(200, body());
  assert.equal((await run()).created, false);
});

test('AC-MAT-01-13: another 2xx or a broken 201 is outcome unknown, with the header id', async () => {
  reply(202, body(), { 'x-correlation-id': 'corr-h' });
  await assert.rejects(run(), (e) => e instanceof MatchError && e.kind === 'unknown');
  reply(201, { data: data({ line_count: 9 }) }, { 'x-correlation-id': 'corr-h' });
  await assert.rejects(
    run(),
    (e) => e instanceof MatchError && e.kind === 'unknown' && e.correlationId === 'corr-h'
  );
  globalThis.fetch = (async () => {
    throw new TypeError('network');
  }) as unknown as typeof fetch;
  await assert.rejects(run(), (e) => e instanceof MatchError && e.kind === 'unknown');
});

test('AC-MAT-01-15: the status line is reported before the body is read', async () => {
  reply(401, { error: { code: 'SESSION_INVALID' }, meta: { correlation_id: 'corr-401' } });
  const seen: number[] = [];
  await assert.rejects(
    runStatementMatch('tok', IMPORT, (s) => seen.push(s), new AbortController().signal),
    (e) => e instanceof MatchError && e.kind === 'expired' && e.correlationId === 'corr-401'
  );
  assert.deepEqual(seen, [401]);
});

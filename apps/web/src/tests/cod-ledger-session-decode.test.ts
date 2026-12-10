import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { CodLedgerEntry } from '@shipde/contracts';
import { emitAuthTokenChange } from '@/context/auth-events';
import {
  CodLedgerApiError,
  decodeLedger,
  fetchCodLedger,
  isLedgerEntry,
} from '@/features/cod-ledger/cod-ledger-api';
import {
  beginLedgerSession,
  isCurrentSession,
  noteAuthToken,
  readSessionEnd,
  reportSessionEnd,
  resetSessionEnd,
  visibleSessionEnd,
} from '@/features/cod-ledger/session-end';

// FEAT-COD-01 Slice B review round 1: the 401 record lives in module memory with token-checked
// writes (D14), and strict decoding enforces the D5 statement invariants (D13).
const storage = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, v),
  removeItem: (k: string) => void storage.delete(k),
};
Object.assign(globalThis, { localStorage, window: { localStorage } });

let logouts = 0;
const logout = () => {
  logouts += 1;
  storage.delete('shipde_session_ref');
  emitAuthTokenChange(null); // AuthProvider's token effect after logout().
};
function signIn(token: string) {
  storage.set('shipde_session_ref', token);
  noteAuthToken(token);
}

beforeEach(() => {
  storage.clear();
  logouts = 0;
  resetSessionEnd();
});

test('the status line signs out with the header id; the body id fills in after', () => {
  signIn('token-a');
  const a = beginLedgerSession('token-a');
  reportSessionEnd(a, 'corr-header', logout);
  assert.equal(logouts, 1);
  assert.deepEqual(readSessionEnd(), {
    token: 'token-a',
    correlationId: 'corr-header',
    stale: false,
  });
  noteAuthToken(null); // AppShell remounts the page while signed out.
  reportSessionEnd(a, 'corr-401', logout);
  assert.deepEqual(readSessionEnd(), { token: 'token-a', correlationId: 'corr-401', stale: false });
  assert.equal(logouts, 1);
});

test("an older session's late 401 body never replaces the newer session's record", () => {
  signIn('token-a');
  const a = beginLedgerSession('token-a');
  reportSessionEnd(a, null, logout);
  signIn('token-b');
  assert.equal(readSessionEnd(), null);
  reportSessionEnd(beginLedgerSession('token-b'), 'corr-b', logout);
  noteAuthToken(null);
  reportSessionEnd(a, 'corr-a', logout);
  assert.deepEqual(readSessionEnd(), { token: 'token-b', correlationId: 'corr-b', stale: false });
  assert.equal(logouts, 2);
});

test("a stale tab's 401 keeps the newer stored session", () => {
  signIn('token-a');
  const a = beginLedgerSession('token-a');
  storage.set('shipde_session_ref', 'token-newer');
  reportSessionEnd(a, 'corr-a', logout);
  assert.deepEqual(readSessionEnd(), { token: 'token-a', correlationId: 'corr-a', stale: true });
  assert.equal(storage.get('shipde_session_ref'), 'token-newer');
  assert.equal(logouts, 0);
});

test('a sign-in on another page discards the 401 record before the ledger is seen again', () => {
  // Codex round 2 repro: A's ledger gets a 401, the user follows the sign-in link and signs in as
  // B, signs out from the dashboard without opening the ledger, then goes Back to the ledger.
  // Only AuthProvider's token announcements happen in between; the ledger page is not mounted.
  storage.set('shipde_session_ref', 'token-a');
  emitAuthTokenChange('token-a');
  const a = beginLedgerSession('token-a');
  reportSessionEnd(a, 'corr-a', logout);
  assert.equal(visibleSessionEnd(null)?.correlationId, 'corr-a');
  storage.set('shipde_session_ref', 'token-b');
  emitAuthTokenChange('token-b');
  storage.delete('shipde_session_ref');
  emitAuthTokenChange(null);
  assert.equal(readSessionEnd(), null);
  assert.equal(visibleSessionEnd(null), null);
  // A late body for A's 401 cannot bring the record back either.
  reportSessionEnd(a, 'corr-a-late', logout);
  assert.equal(visibleSessionEnd(null), null);
});

test('signing in again with the same token still starts a new generation', () => {
  storage.set('shipde_session_ref', 'token-a');
  emitAuthTokenChange('token-a');
  reportSessionEnd(beginLedgerSession('token-a'), 'corr-a', logout);
  storage.set('shipde_session_ref', 'token-a');
  emitAuthTokenChange('token-a');
  emitAuthTokenChange(null);
  assert.equal(visibleSessionEnd(null), null);
  assert.equal(readSessionEnd(), null);
});

test('a delayed 401 body from before a same-token re-sign-in neither records nor signs out', () => {
  // Codex round 3 repro: the 401 headers sign out, the user signs in again with the same token
  // string, then the old request's body arrives.
  signIn('token-a');
  const old = beginLedgerSession('token-a');
  reportSessionEnd(old, 'corr-header', logout); // 401 status line
  assert.equal(logouts, 1);
  signIn('token-a'); // same-token sign-in: generation N+1
  const fresh = beginLedgerSession('token-a');
  assert.equal(isCurrentSession(old), false);
  assert.equal(isCurrentSession(fresh), true);
  reportSessionEnd(old, 'corr-old-body', logout); // release the old body
  assert.equal(readSessionEnd(), null);
  assert.equal(visibleSessionEnd('token-a'), null);
  assert.equal(logouts, 1);
  assert.equal(storage.get('shipde_session_ref'), 'token-a');
  // The new sign-in's own 401 still signs out once.
  reportSessionEnd(fresh, 'corr-new', logout);
  assert.equal(logouts, 2);
  assert.equal(readSessionEnd()?.correlationId, 'corr-new');
});

test("the first request after a sign-in captures the new generation before AuthProvider's effect", () => {
  // A child's effect runs before AuthProvider announces the token: the request must not capture
  // the previous (signed-out) generation, or its own 401 would be dropped.
  signIn('token-a');
  reportSessionEnd(beginLedgerSession('token-a'), null, logout);
  storage.set('shipde_session_ref', 'token-a');
  const next = beginLedgerSession('token-a'); // before emitAuthTokenChange('token-a')
  emitAuthTokenChange('token-a'); // AuthProvider's repeat is a no-op
  assert.equal(isCurrentSession(next), true);
  reportSessionEnd(next, 'corr-next', logout);
  assert.equal(logouts, 2);
});

const A = 'aaaaaaaa-0000-4000-8000-000000000001';
const B = 'bbbbbbbb-0000-4000-8000-000000000002';
const multiple = (reports: CodLedgerEntry['statement_reports']): CodLedgerEntry => ({
  shipment_id: '00000000-0000-4000-8000-000000000001',
  tracking_code: 'GHN000001',
  order_code: 'DH-1',
  carrier_code: 'GHN',
  delivered_at: '2026-12-02T03:00:00.000Z',
  expected_cod_vnd: 250000,
  carrier_reported_cod_vnd: null,
  difference_vnd: null,
  statement_count: reports.length,
  statement_reports: reports,
  state: 'MULTIPLE_STATEMENTS',
});

test('MULTIPLE_STATEMENTS needs more than one distinct statement, ordered by id', () => {
  assert.equal(
    isLedgerEntry(
      multiple([
        { statement_id: A, carrier_reported_cod_vnd: 250000 },
        { statement_id: B, carrier_reported_cod_vnd: 120000 },
      ])
    ),
    true
  );
  // The exact Codex repro: two reports of one statement.
  assert.equal(
    isLedgerEntry(
      multiple([
        { statement_id: A, carrier_reported_cod_vnd: 125000 },
        { statement_id: A, carrier_reported_cod_vnd: 125000 },
      ])
    ),
    false
  );
  assert.equal(
    isLedgerEntry(
      multiple([
        { statement_id: A, carrier_reported_cod_vnd: 125000 },
        { statement_id: A.toUpperCase(), carrier_reported_cod_vnd: 125000 },
      ])
    ),
    false
  );
  assert.equal(
    isLedgerEntry(
      multiple([
        { statement_id: B, carrier_reported_cod_vnd: 120000 },
        { statement_id: A, carrier_reported_cod_vnd: 250000 },
      ])
    ),
    false
  );
});

test('D13: a 2xx other than 200 (206 Partial Content) is off-contract, never a page', async () => {
  const realFetch = globalThis.fetch;
  const meta = { correlation_id: 'corr-206', page: 1, page_size: 50, total: 0 };
  try {
    for (const status of [206, 203]) {
      globalThis.fetch = async () =>
        new Response(JSON.stringify({ data: [], meta }), {
          status,
          headers: { 'content-type': 'application/json', 'x-correlation-id': 'hdr' },
        });
      let caught: unknown;
      await fetchCodLedger('t', '', 1, new AbortController().signal).catch((e) => {
        caught = e;
      });
      assert.ok(caught instanceof CodLedgerApiError && caught.kind === 'unavailable');
      assert.equal(caught.correlationId, 'hdr');
      assert.equal(await caught.details, 'corr-206');
    }
    // Round 5: a stalled body still fails at once with the header id (D14).
    globalThis.fetch = async () =>
      new Response(new ReadableStream({ start() {} }), {
        status: 206,
        headers: { 'x-correlation-id': 'corr-hdr' },
      });
    const stalled = await Promise.race([
      fetchCodLedger('t', '', 1, new AbortController().signal).catch((e: unknown) => e),
      new Promise((resolve) => setTimeout(() => resolve('stalled'), 200)),
    ]);
    assert.ok(stalled instanceof CodLedgerApiError, 'a stalled 206 body must not hold the state');
    assert.equal(stalled.correlationId, 'corr-hdr');
    // Round 6: without a header the request's own id shows at once; a stalled body never blanks it.
    for (const status of [206, 503, 403]) {
      globalThis.fetch = async () => new Response(new ReadableStream({ start() {} }), { status });
      const bare = await Promise.race([
        fetchCodLedger('t', '', 1, new AbortController().signal).catch((e: unknown) => e),
        new Promise((resolve) => setTimeout(() => resolve('stalled'), 200)),
      ]);
      assert.ok(
        bare instanceof CodLedgerApiError,
        `a stalled ${status} body must not hold the state`
      );
      assert.ok(typeof bare.correlationId === 'string' && bare.correlationId.trim() !== '');
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

// FEAT-COD-01 A2 (D20, AC-COD-01-14): the bank leg and the summary are top-level keys beside
// `data`, so the merged screen decodes an A2 answer unchanged.
test('an A2 answer with bank_legs and a summary still decodes its lines', () => {
  const line = multiple([
    { statement_id: A, carrier_reported_cod_vnd: 250000 },
    { statement_id: B, carrier_reported_cod_vnd: 120000 },
  ]);
  const body = {
    data: [line],
    bank_legs: [
      {
        shipment_id: line.shipment_id,
        bank_status: 'NOT_IN_BATCH',
        bank_received_cod_vnd: null,
        bank_batch: null,
      },
    ],
    summary: null,
    meta: { correlation_id: 'corr-a2', page: 1, page_size: 50 },
  };
  assert.deepEqual(decodeLedger(body, 1), [line]);
});

import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { CodLedgerEntry } from '@shipde/contracts';
import { emitAuthTokenChange } from '@/context/auth-events';
import { isLedgerEntry } from '@/features/cod-ledger/cod-ledger-api';
import {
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
  storage.delete('shipde_token');
  emitAuthTokenChange(null); // AuthProvider's token effect after logout().
};
function signIn(token: string) {
  storage.set('shipde_token', token);
  noteAuthToken(token);
}

beforeEach(() => {
  storage.clear();
  logouts = 0;
  resetSessionEnd();
});

test('the status line signs out with the header id; the body id fills in after', () => {
  signIn('token-a');
  reportSessionEnd('token-a', 'corr-header', logout);
  assert.equal(logouts, 1);
  assert.deepEqual(readSessionEnd(), {
    token: 'token-a',
    correlationId: 'corr-header',
    stale: false,
  });
  noteAuthToken(null); // AppShell remounts the page while signed out.
  reportSessionEnd('token-a', 'corr-401', logout);
  assert.deepEqual(readSessionEnd(), { token: 'token-a', correlationId: 'corr-401', stale: false });
  assert.equal(logouts, 1);
});

test("an older session's late 401 body never replaces the newer session's record", () => {
  signIn('token-a');
  reportSessionEnd('token-a', null, logout);
  signIn('token-b');
  assert.equal(readSessionEnd(), null);
  reportSessionEnd('token-b', 'corr-b', logout);
  noteAuthToken(null);
  reportSessionEnd('token-a', 'corr-a', logout);
  assert.deepEqual(readSessionEnd(), { token: 'token-b', correlationId: 'corr-b', stale: false });
  assert.equal(logouts, 2);
});

test("a stale tab's 401 keeps the newer stored session", () => {
  signIn('token-a');
  storage.set('shipde_token', 'token-newer');
  reportSessionEnd('token-a', 'corr-a', logout);
  assert.deepEqual(readSessionEnd(), { token: 'token-a', correlationId: 'corr-a', stale: true });
  assert.equal(storage.get('shipde_token'), 'token-newer');
  assert.equal(logouts, 0);
});

test('a sign-in on another page discards the 401 record before the ledger is seen again', () => {
  // Codex round 2 repro: A's ledger gets a 401, the user follows the sign-in link and signs in as
  // B, signs out from the dashboard without opening the ledger, then goes Back to the ledger.
  // Only AuthProvider's token announcements happen in between; the ledger page is not mounted.
  storage.set('shipde_token', 'token-a');
  emitAuthTokenChange('token-a');
  reportSessionEnd('token-a', 'corr-a', logout);
  assert.equal(visibleSessionEnd(null)?.correlationId, 'corr-a');
  storage.set('shipde_token', 'token-b');
  emitAuthTokenChange('token-b');
  storage.delete('shipde_token');
  emitAuthTokenChange(null);
  assert.equal(readSessionEnd(), null);
  assert.equal(visibleSessionEnd(null), null);
  // A late body for A's 401 cannot bring the record back either.
  reportSessionEnd('token-a', 'corr-a-late', logout);
  assert.equal(visibleSessionEnd(null), null);
});

test('signing in again with the same token still starts a new generation', () => {
  storage.set('shipde_token', 'token-a');
  emitAuthTokenChange('token-a');
  reportSessionEnd('token-a', 'corr-a', logout);
  storage.set('shipde_token', 'token-a');
  emitAuthTokenChange('token-a');
  emitAuthTokenChange(null);
  assert.equal(visibleSessionEnd(null), null);
  assert.equal(readSessionEnd(), null);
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

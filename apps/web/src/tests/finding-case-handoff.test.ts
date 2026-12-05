import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  discardOtherSessionCode,
  handOffSessionCode,
  peekSessionCode,
  sessionFingerprint,
  takeSessionCode,
} from '@/features/finding-cases/session-handoff';
import { FINDING } from './finding-case-fixtures';

// FEAT-CAS-01 Slice B (D11, AC-CAS-01-10): the 401 lookup code crosses AppShell's remount once.
const OTHER = '99999999-9999-4999-8999-999999999999';
const T0 = 1_000_000;

beforeEach(() => {
  // Drain whatever an earlier test left behind.
  takeSessionCode(FINDING, T0);
  takeSessionCode(OTHER, T0);
});

test('AC-CAS-01-10: the signed-out remount of the finding gets the code exactly once', () => {
  handOffSessionCode(FINDING, 'session-token', 'corr-SESSION_INVALID', T0);
  assert.equal(peekSessionCode(FINDING, T0 + 10), 'corr-SESSION_INVALID');
  assert.equal(peekSessionCode(FINDING, T0 + 20), 'corr-SESSION_INVALID');
  assert.equal(takeSessionCode(FINDING, T0 + 30), 'corr-SESSION_INVALID');
  assert.equal(takeSessionCode(FINDING, T0 + 40), null);
  assert.equal(peekSessionCode(FINDING, T0 + 50), null);
});

test('D11: another finding never shows the code', () => {
  handOffSessionCode(FINDING, 'session-token', 'corr-SESSION_INVALID', T0);
  assert.equal(takeSessionCode(OTHER, T0 + 10), null);
  assert.equal(takeSessionCode(FINDING, T0 + 20), 'corr-SESSION_INVALID');
});

test('D11: an unclaimed code expires', () => {
  handOffSessionCode(FINDING, 'session-token', 'corr-SESSION_INVALID', T0);
  assert.equal(takeSessionCode(FINDING, T0 + 5_000), null);
});

test('D11: a mount under a new session discards the ended session code', () => {
  handOffSessionCode(FINDING, 'session-token', 'corr-SESSION_INVALID', T0);
  discardOtherSessionCode('session-token');
  assert.equal(peekSessionCode(FINDING, T0 + 10), 'corr-SESSION_INVALID');
  discardOtherSessionCode('new-token');
  assert.equal(takeSessionCode(FINDING, T0 + 20), null);
});

test('D11: the fingerprint is not the token', () => {
  const print = sessionFingerprint('session-token');
  assert.match(print, /^[0-9a-f]{8}$/);
  assert.notEqual(print, sessionFingerprint('new-token'));
  assert.ok(!print.includes('session'));
});

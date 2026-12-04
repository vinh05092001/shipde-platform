import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SignedOutClaim } from '@/features/claim-submit/ClaimCaseScreen';
import {
  discardOtherSessionCode,
  handOffSessionCode,
  peekSessionCode,
  sessionFingerprint,
  takeSessionCode,
} from '@/features/claim-submit/session-handoff';

// FEAT-CLM-03 D12 (AC-CLM-03-14) and FEAT-CLM-04 AC-CLM-04-16: a 401 signs out with its lookup
// code, and that code crosses AppShell's remount of the claim screen once.
const CLAIM = '11111111-1111-4111-8111-111111111111';
const OTHER = '99999999-9999-4999-8999-999999999999';
const T0 = 1_000_000;
const CODE = 'corr-SESSION_INVALID';

beforeEach(() => {
  // Drain whatever an earlier test left behind.
  takeSessionCode(CLAIM, T0);
  takeSessionCode(OTHER, T0);
});

test('AC-CLM-03-14: the remounted signed-out claim screen shows the 401 lookup code', () => {
  handOffSessionCode(CLAIM, 'session-token', CODE);
  // A fresh mount (what AppShell does after logout) starts with no state of its own.
  const html = renderToStaticMarkup(createElement(SignedOutClaim, { claimId: CLAIM }));
  assert.match(html, /data-testid="state-unauthenticated"/);
  assert.ok(html.includes(CODE), 'the lookup code survives the remount');
  assert.ok(!html.includes('session-token'), 'the token is never shown');
});

test('AC-CLM-04-16: another claim signed out never shows the code', () => {
  handOffSessionCode(CLAIM, 'session-token', CODE);
  const html = renderToStaticMarkup(createElement(SignedOutClaim, { claimId: OTHER }));
  assert.ok(!html.includes(CODE));
});

test('the signed-out remount gets the code exactly once', () => {
  handOffSessionCode(CLAIM, 'session-token', CODE, T0);
  assert.equal(peekSessionCode(CLAIM, T0 + 10), CODE);
  assert.equal(peekSessionCode(CLAIM, T0 + 20), CODE);
  assert.equal(takeSessionCode(CLAIM, T0 + 30), CODE);
  assert.equal(takeSessionCode(CLAIM, T0 + 40), null);
  assert.equal(peekSessionCode(CLAIM, T0 + 50), null);
});

test('another claim cannot take the code', () => {
  handOffSessionCode(CLAIM, 'session-token', CODE, T0);
  assert.equal(takeSessionCode(OTHER, T0 + 10), null);
  assert.equal(takeSessionCode(CLAIM, T0 + 20), CODE);
});

test('an unclaimed code expires', () => {
  handOffSessionCode(CLAIM, 'session-token', CODE, T0);
  assert.equal(takeSessionCode(CLAIM, T0 + 5_000), null);
});

test('a mount under a new session discards the ended session code', () => {
  handOffSessionCode(CLAIM, 'session-token', CODE, T0);
  discardOtherSessionCode('session-token');
  assert.equal(peekSessionCode(CLAIM, T0 + 10), CODE);
  discardOtherSessionCode('new-token');
  assert.equal(takeSessionCode(CLAIM, T0 + 20), null);
});

test('the fingerprint is not the token', () => {
  const print = sessionFingerprint('session-token');
  assert.match(print, /^[0-9a-f]{8}$/);
  assert.notEqual(print, sessionFingerprint('new-token'));
  assert.ok(!print.includes('session'));
});

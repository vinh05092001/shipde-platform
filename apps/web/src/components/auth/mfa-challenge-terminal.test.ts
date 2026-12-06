import assert from 'node:assert';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import {
  MFA_CHALLENGE_EXPIRED_NOTICE,
  MFA_CHALLENGE_EXPIRED_TITLE,
  isTerminalMfaChallenge,
} from './mfa-challenge-terminal';

// FEAT-AUTH-05 web-only recovery. Benign regression: no real credentials, no network; fetch is a
// stub. A terminal HTTP 410 MFA_CHALLENGE_EXPIRED must be flagged for LoginView, and every other
// failure of the same two calls must stay recoverable (not flagged).

type Auth = ReturnType<typeof useAuth>;
let auth: Auth | undefined;
function Capture({ capture }: { capture: (value: Auth) => void }): null {
  capture(useAuth());
  return null;
}
renderToStaticMarkup(
  React.createElement(
    AuthProvider,
    null,
    React.createElement(Capture, { capture: (value) => (auth = value) })
  )
);
assert.ok(auth, 'useAuth is available inside AuthProvider');
const api = auth as Auth;

const realFetch = globalThis.fetch;
function answer(status: number, error: Record<string, unknown>) {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error }), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
}

async function main() {
  // The exact terminal pair only.
  assert.equal(isTerminalMfaChallenge(410, 'MFA_CHALLENGE_EXPIRED'), true);
  for (const [status, code] of [
    [400, 'MFA_CHALLENGE_EXPIRED'],
    [410, 'MFA_CODE_INVALID'],
    [410, 'CHALLENGE_EXPIRED'],
    [410, undefined],
    [403, 'MFA_CHALLENGE_INVALID'],
    [400, 'MFA_CODE_INVALID'],
    [429, 'RATE_LIMITED'],
    [503, undefined],
  ] as const) {
    assert.equal(isTerminalMfaChallenge(status, code), false, `${status} ${String(code)}`);
  }

  const calls = {
    totp: () => api.verifyMfaChallenge('opaque-challenge', '123456'),
    recovery: () => api.verifyMfaRecovery('opaque-challenge', 'ABCD-EFGH'),
  };
  try {
    for (const [name, call] of Object.entries(calls)) {
      answer(410, { code: 'MFA_CHALLENGE_EXPIRED', message: 'server text' });
      const terminal = await call();
      assert.equal(terminal.success, false, `${name}: not signed in`);
      assert.equal(terminal.code, 'MFA_CHALLENGE_EXPIRED', name);
      assert.equal(terminal.challengeTerminal, true, `${name}: terminal 410`);

      // Preserved recoverable failures: wrong code, rate limit, legacy codes, server error.
      answer(400, { code: 'MFA_CODE_INVALID', message: 'Mã không đúng' });
      const wrong = await call();
      assert.equal(wrong.challengeTerminal, false, `${name}: wrong code stays recoverable`);
      assert.equal(wrong.error, 'Mã không đúng', name);

      answer(429, { code: 'RATE_LIMITED', message: 'Quá nhiều lần', retry_after: 90 });
      const limited = await call();
      assert.equal(limited.challengeTerminal, false, `${name}: rate limit stays recoverable`);
      assert.equal(limited.retryAfterSeconds, 90, name);

      answer(410, { code: 'CHALLENGE_EXPIRED', message: 'legacy' });
      assert.equal((await call()).challengeTerminal, false, `${name}: legacy code unchanged`);

      answer(503, { code: 'SERVICE_UNAVAILABLE', message: 'later' });
      assert.equal((await call()).challengeTerminal, false, `${name}: 5xx stays recoverable`);

      globalThis.fetch = (async () => {
        throw new TypeError('offline');
      }) as typeof fetch;
      const offline = await call();
      assert.equal(offline.code, 'NETWORK_ERROR', name);
      assert.equal(offline.challengeTerminal, undefined, `${name}: network stays recoverable`);
    }
  } finally {
    globalThis.fetch = realFetch;
  }

  // Client-owned localized copy is non-empty Vietnamese and says no session was created.
  assert.ok(MFA_CHALLENGE_EXPIRED_TITLE.length > 0);
  assert.match(MFA_CHALLENGE_EXPIRED_NOTICE, /đăng nhập lại/);
  assert.match(MFA_CHALLENGE_EXPIRED_NOTICE, /Chưa có phiên đăng nhập nào/);

  console.log('mfa-challenge-terminal: all assertions passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

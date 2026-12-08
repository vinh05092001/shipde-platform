import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { revokeThenClear } from '@/components/sessions/session-api';

// P1-1: logout revokes the server session before local state is cleared, and always clears.

test('revokes the server session before clearing local state', async () => {
  const order: string[] = [];
  await revokeThenClear(
    'v1.token',
    () => order.push('clear'),
    async (token) => {
      order.push(`revoke:${token}`);
      return true;
    }
  );
  assert.deepEqual(order, ['revoke:v1.token', 'clear']);
});

test('clears local state when the revoke request fails', async () => {
  let cleared = false;
  await revokeThenClear(
    'v1.token',
    () => {
      cleared = true;
    },
    async () => {
      throw new Error('network down');
    }
  );
  assert.equal(cleared, true);
});

test('stops waiting after the timeout, aborts the request and still clears', async () => {
  let cleared = false;
  let aborted = false;
  const started = Date.now();
  await revokeThenClear(
    'v1.token',
    () => {
      cleared = true;
    },
    (_token, signal) =>
      new Promise(() => {
        signal.addEventListener('abort', () => {
          aborted = true;
        });
      }),
    50
  );
  assert.equal(cleared, true);
  assert.equal(aborted, true);
  assert.ok(Date.now() - started < 1000);
});

test('does not call the server without a token', async () => {
  let calls = 0;
  let cleared = false;
  await revokeThenClear(
    null,
    () => {
      cleared = true;
    },
    async () => {
      calls++;
      return true;
    }
  );
  assert.equal(calls, 0);
  assert.equal(cleared, true);
});

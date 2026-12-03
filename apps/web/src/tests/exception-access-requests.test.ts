import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { loadAccess } from '@/features/exceptions/exceptions-api';
import {
  type Lookup,
  readSessionEnd,
  replacesLookup,
  reportSessionEnd,
  resetSessionEnd,
} from '@/features/exceptions/session-end';

// FEAT-EXC-02 Slice B (D10), review round 5: GET /me and GET /roles are two HTTP requests, so each
// gets its own request id and fallback code; a later /roles answer can never replace or fill the
// lookup code of /me's earlier 401 or 403.
const storage = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  },
});

/** /me answers first with no header; /roles answers later with its own correlation id. */
function stubFetch(status: number) {
  globalThis.fetch = (async (url: string) => {
    const roles = String(url).endsWith('/roles');
    if (roles) await new Promise((resolve) => setTimeout(resolve, 20));
    const headers = roles ? { 'x-correlation-id': 'corr-roles' } : undefined;
    return new Response('{}', { status, headers });
  }) as typeof fetch;
}

/** What the hook's statusFor does, recording every report per request. */
function recorder() {
  const reports: Lookup[] = [];
  const reportFor =
    (request: string, fallback: string | null) => (status: number, header: string | null) => {
      if (status !== 401 && status !== 403) return;
      const correlationId = header ?? (status === 401 ? fallback : null);
      const report = { request, correlationId, server: header !== null };
      reports.push(report);
      if (status === 401) reportSessionEnd('tok-a', report, () => storage.delete('shipde_token'));
    };
  return { reports, reportFor };
}

beforeEach(() => {
  resetSessionEnd();
  storage.clear();
  storage.set('shipde_token', 'tok-a');
});

test('a later /roles 401 cannot replace the fallback code of /me’s first 401', async () => {
  stubFetch(401);
  const { reports, reportFor } = recorder();
  const answer = await loadAccess('tok-a', new AbortController().signal, reportFor);
  assert.equal(answer, 'session');
  assert.equal(reports.length, 2);
  const [me, roles] = reports;
  assert.notEqual(me.request, roles.request, 'each HTTP request has its own id');
  assert.notEqual(me.correlationId, null);
  const record = readSessionEnd();
  assert.equal(record?.request, me.request);
  assert.equal(record?.correlationId, me.correlationId);
  assert.equal(record?.server, false);
});

test('a later /roles 403 cannot fill the missing code of /me’s first 403', async () => {
  stubFetch(403);
  const { reports, reportFor } = recorder();
  const answer = await loadAccess('tok-a', new AbortController().signal, reportFor);
  assert.equal(answer, 'forbidden');
  const [me, roles] = reports;
  assert.equal(me.correlationId, null);
  assert.equal(roles.correlationId, 'corr-roles');
  assert.equal(replacesLookup(me, roles), false, 'another request never fills the lock code');
});

test('each request gets a distinct fallback code', async () => {
  stubFetch(200);
  const calls: Array<[string, string | null]> = [];
  await loadAccess('tok-a', new AbortController().signal, (request, fallback) => {
    calls.push([request, fallback]);
    return () => {};
  });
  assert.equal(calls.length, 2);
  assert.equal(new Set(calls.flat()).size, 4);
});

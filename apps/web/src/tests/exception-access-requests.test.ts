import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { loadAccess } from '@/features/exceptions/access-check';
import { statusLineLookup } from '@/features/exceptions/status-line';
import { ME_BODY, rolesBody } from './exception-access-fixtures';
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

/** Longer than stubFetch's /roles delay. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 30));

/** What the hook's status-line handler does, recording every report per request. */
function recorder() {
  const reports: Lookup[] = [];
  const reportFor =
    (request: string, fallback: string) => (status: number, header: string | null) => {
      if (status !== 401 && status !== 403) return;
      // Round 10: header, else this request's own fallback, for a 401 and a 403 alike.
      const report = statusLineLookup(request, fallback, header);
      reports.push(report);
      if (status === 401)
        reportSessionEnd('tok-a', report, () => storage.delete('shipde_session_ref'));
    };
  return { reports, reportFor };
}

beforeEach(() => {
  resetSessionEnd();
  storage.clear();
  storage.set('shipde_session_ref', 'tok-a');
});

test('a later /roles 401 cannot replace the fallback code of /me’s first 401', async () => {
  stubFetch(401);
  const { reports, reportFor } = recorder();
  const { answer } = await loadAccess('tok-a', new AbortController().signal, reportFor);
  assert.equal(answer, 'session');
  await tick(); // /me decided at once (round 7); /roles' status line comes later
  assert.equal(reports.length, 2);
  const [me, roles] = reports;
  assert.notEqual(me.request, roles.request, 'each HTTP request has its own id');
  assert.notEqual(me.correlationId, null);
  const record = readSessionEnd();
  assert.equal(record?.request, me.request);
  assert.equal(record?.correlationId, me.correlationId);
  assert.equal(record?.source, 'client');
});

test('a later /roles 403 cannot fill the missing code of /me’s first 403', async () => {
  stubFetch(403);
  const { reports, reportFor } = recorder();
  const { answer } = await loadAccess('tok-a', new AbortController().signal, reportFor);
  assert.equal(answer, 'forbidden');
  await tick();
  const [me, roles] = reports;
  assert.equal(me.source, 'client', 'the status line shows /me’s own fallback (round 10)');
  assert.ok(me.correlationId);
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

// Review round 6: a failed access check must keep the lookup code of the request that failed,
// with the list's precedence (body meta.correlation_id, then x-correlation-id, then that request's
// own client fallback), and a 401/403 body must be able to fill the status-line report.
type Reply = { status: number; body?: unknown; header?: string } | 'network';
const ME_OK = { status: 200, body: ME_BODY };
const ROLES_OK = { status: 200, body: rolesBody(['shipment:track_exceptions']) };

function stubEach(me: Reply, roles: Reply) {
  globalThis.fetch = (async (url: string) => {
    const reply = String(url).endsWith('/roles') ? roles : me;
    if (reply === 'network') throw new TypeError('Failed to fetch');
    const headers = reply.header ? { 'x-correlation-id': reply.header } : undefined;
    const text = reply.body === undefined ? null : JSON.stringify(reply.body);
    return new Response(text, { status: reply.status, headers });
  }) as typeof fetch;
}

/** Runs the check, recording each request's id and fallback in call order (/me first). */
async function check() {
  const calls: Array<{ request: string; fallback: string }> = [];
  const result = await loadAccess('tok-a', new AbortController().signal, (request, fallback) => {
    calls.push({ request, fallback });
    return () => {};
  });
  return { result, me: calls[0], roles: calls[1] };
}

test('a /me 500 keeps the server header code; /roles 200', async () => {
  stubEach({ status: 500, header: 'corr-me' }, ROLES_OK);
  const { result, me } = await check();
  assert.equal(result.answer, 'unavailable');
  assert.equal(result.error?.correlationId, 'corr-me');
  assert.equal(result.error?.source, 'header');
  assert.equal(result.request, me.request);
});

test('the body code wins over the header, as on the list error path', async () => {
  stubEach(ME_OK, {
    status: 502,
    header: 'corr-hdr',
    body: { meta: { correlation_id: 'corr-b' } },
  });
  const { result, roles } = await check();
  assert.equal(result.answer, 'unavailable');
  assert.equal(result.error?.correlationId, 'corr-b');
  assert.equal(result.request, roles.request);
});

test('with no server code the failed request’s own client fallback is shown', async () => {
  stubEach({ status: 500, body: { meta: { correlation_id: '  ' } } }, ROLES_OK);
  const { result, me } = await check();
  assert.equal(result.error?.correlationId, me.fallback);
  assert.equal(result.error?.source, 'client');
  stubEach(ME_OK, 'network');
  const net = await check();
  assert.equal(net.result.answer, 'unavailable');
  assert.equal(net.result.error?.correlationId, net.roles.fallback);
});

test('an off-contract 200 keeps that request’s lookup code', async () => {
  stubEach(ME_OK, { status: 200, header: 'corr-roles', body: { data: { roles: 'x' } } });
  const { result } = await check();
  assert.equal(result.answer, 'unavailable');
  assert.equal(result.error?.correlationId, 'corr-roles');
  stubEach({ status: 204, header: 'corr-204' }, ROLES_OK);
  assert.equal((await check()).result.error?.correlationId, 'corr-204');
});

test('a 403 or 401 body fills the code its status line lacked, for that request only', async () => {
  stubEach({ status: 403, body: { meta: { correlation_id: 'corr-403' } } }, ROLES_OK);
  const denied = await check();
  assert.equal(denied.result.answer, 'forbidden');
  assert.equal(denied.result.error?.correlationId, 'corr-403');
  assert.equal(denied.result.request, denied.me.request);
  stubEach(ME_OK, { status: 401, body: { meta: { correlation_id: 'corr-401' } } });
  const ended = await check();
  assert.equal(ended.result.answer, 'session');
  assert.equal(ended.result.error?.correlationId, 'corr-401');
  assert.equal(ended.result.request, ended.roles.request);
});

test('no permission is forbidden with no error code; granted is allowed', async () => {
  stubEach(ME_OK, { ...ROLES_OK, body: { data: { roles: [] }, meta: { correlation_id: 'c' } } });
  assert.equal((await check()).result.answer, 'forbidden');
  stubEach(ME_OK, ROLES_OK);
  const ok = await check();
  assert.equal(ok.result.answer, 'allowed');
  assert.equal(ok.result.error, null);
});

// Review round 7: each request's denial body reaches its owner as soon as that body is read, and
// the first failure decides, even while the other request never answers.
function stallRoles(me: Reply) {
  globalThis.fetch = (async (url: string) => {
    if (String(url).endsWith('/roles')) return new Promise<Response>(() => {});
    if (me === 'network') throw new TypeError('Failed to fetch');
    const headers = me.header ? { 'x-correlation-id': me.header } : undefined;
    return new Response(JSON.stringify(me.body ?? {}), { status: me.status, headers });
  }) as typeof fetch;
}
const DENIED = (status: number) => ({ status, body: { meta: { correlation_id: 'corr-me' } } });

test('a /me 401 body code reaches the session-end record while /roles stalls', async () => {
  stallRoles(DENIED(401));
  const { reports, reportFor } = recorder();
  void loadAccess('tok-a', new AbortController().signal, reportFor, (status, request, error) => {
    const { correlationId, source } = error;
    if (status === 401)
      reportSessionEnd('tok-a', { request, correlationId, source }, () => undefined);
  });
  await tick();
  assert.equal(reports.length, 1, 'only /me answered');
  const record = readSessionEnd();
  assert.equal(record?.request, reports[0].request);
  assert.equal(record?.correlationId, 'corr-me');
  assert.equal(record?.source, 'body');
});

test('a /me 403 body code fills the lock while /roles stalls', async () => {
  stallRoles(DENIED(403));
  // What the hook's lock does: the status line takes it, then only replacesLookup may change it.
  const lock: { held: Lookup | null } = { held: null };
  const take = (next: Lookup) => {
    if (lock.held === null || replacesLookup(lock.held, next)) lock.held = next;
  };
  const reportFor =
    (request: string, fallback: string) => (status: number, header: string | null) => {
      if (status === 403) take(statusLineLookup(request, fallback, header));
    };
  const result = loadAccess('tok-a', new AbortController().signal, reportFor, (_s, request, e) =>
    take({ request, correlationId: e.correlationId, source: e.source })
  );
  const done = await Promise.race([result, tick().then(() => null)]);
  assert.equal(lock.held?.correlationId, 'corr-me');
  assert.equal(lock.held?.source, 'body');
  assert.equal(done?.answer, 'forbidden', 'the check decides without /roles');
  assert.equal(done?.error?.correlationId, 'corr-me');
});

test('a /me failure decides the access error with its code while /roles stalls', async () => {
  stallRoles({ status: 503, header: 'corr-503' });
  const result = loadAccess('tok-a', new AbortController().signal, () => () => {});
  const done = await Promise.race([result, tick().then(() => null)]);
  assert.equal(done?.answer, 'unavailable');
  assert.equal(done?.error?.correlationId, 'corr-503');
});

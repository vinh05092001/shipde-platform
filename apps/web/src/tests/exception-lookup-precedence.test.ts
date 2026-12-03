import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { type WorkboxError, fetchWorkbox } from '@/features/exceptions/exceptions-api';
import {
  type Lookup,
  readSessionEnd,
  replacesLookup,
  reportSessionEnd,
  resetSessionEnd,
} from '@/features/exceptions/session-end';

// FEAT-EXC-02 Slice B, review round 9 (D10): one precedence rule for the same request, body
// meta.correlation_id > x-correlation-id header > client fallback. The status line reports the
// header's id first; when the same request's body arrives with its own id, the body's id replaces
// it, on the sign-in panel (session-end record) and on the 403 lock. Another request's id never
// replaces or fills. The handlers below are what useExceptionWorkbox does with each report.
const storage = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  },
});
beforeEach(() => {
  resetSessionEnd();
  storage.clear();
  storage.set('shipde_token', 'tok-a');
});

function stub(status: number, header: string | null, body: string | null) {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(body === null ? {} : { meta: { correlation_id: body } }), {
      status,
      headers: header ? { 'x-correlation-id': header } : undefined,
    })) as typeof fetch;
}

/** The hook's lock: the first 403 takes it, then only replacesLookup may change its code. */
function lockHolder() {
  const lock: { held: Lookup | null } = { held: null };
  const take = (next: Lookup) => {
    if (lock.held === null || replacesLookup(lock.held, next)) lock.held = next;
  };
  return { lock, take };
}

/** One list request as the hook sends it: status line report, then the rejected body's report. */
async function listRequest(request: string, onReport: (status: number, report: Lookup) => void) {
  const onStatus = (status: number, header: string | null) =>
    onReport(status, {
      request,
      correlationId: header,
      source: header !== null ? 'header' : 'client',
    });
  const filters = { type: '', status: '' } as const;
  const caught = await fetchWorkbox('tok-a', filters, 1, new AbortController().signal, onStatus)
    .then(() => null)
    .catch((e: WorkboxError) => e);
  assert.ok(caught);
  const { correlationId, source } = caught;
  onReport(caught.kind === 'session' ? 401 : 403, { request, correlationId, source });
}

const endSession = (status: number, report: Lookup) => {
  if (status === 401) reportSessionEnd('tok-a', report, () => storage.delete('shipde_token'));
};

test('list 401: header corr-header then body corr-body -> the panel shows corr-body', async () => {
  stub(401, 'corr-header', 'corr-body');
  const seen: Array<string | null> = [];
  await listRequest('req-1', (status, report) => {
    endSession(status, report);
    seen.push(readSessionEnd()?.correlationId ?? null);
  });
  assert.deepEqual(seen, ['corr-header', 'corr-body']);
  assert.equal(readSessionEnd()?.source, 'body');
});

test('list 401 without a body code keeps the header code, never a client fallback', async () => {
  stub(401, 'corr-header', null);
  await listRequest('req-1', endSession);
  assert.equal(readSessionEnd()?.correlationId, 'corr-header');
});

test('403 lock: header corr-header then body corr-body -> the lock shows corr-body', async () => {
  stub(403, 'corr-header', 'corr-body');
  const { lock, take } = lockHolder();
  await listRequest('req-1', (status, report) => {
    if (status === 403) take(report);
  });
  assert.equal(lock.held?.correlationId, 'corr-body');
  assert.equal(lock.held?.source, 'body');
});

test("another request's body never replaces or fills the owner's code", async () => {
  stub(401, 'corr-header', null);
  await listRequest('req-1', endSession);
  stub(401, null, 'corr-other');
  await listRequest('req-2', endSession);
  assert.equal(readSessionEnd()?.request, 'req-1');
  assert.equal(readSessionEnd()?.correlationId, 'corr-header');

  const { lock, take } = lockHolder();
  const onlyStatusLine = (status: number, report: Lookup) =>
    status === 403 && report.correlationId === null && take(report);
  stub(403, null, null);
  await listRequest('req-a', onlyStatusLine); // the lock is held, its body not yet read
  assert.equal(lock.held?.correlationId, null);
  stub(403, 'corr-hdr-b', 'corr-body-b');
  await listRequest('req-b', (status, report) => status === 403 && take(report));
  assert.equal(lock.held?.request, 'req-a');
  assert.equal(lock.held?.correlationId, null, 'another request never fills the lock');
});

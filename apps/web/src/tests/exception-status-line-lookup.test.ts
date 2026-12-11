import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { AccessCheck } from '@/features/exceptions/access-check';
import {
  readSessionEnd,
  reportSessionEnd,
  resetSessionEnd,
} from '@/features/exceptions/session-end';
import {
  type DenialHandlers,
  type ListOutcome,
  type Locked,
  checkAccess,
  nextLock,
  sendList,
} from '@/features/exceptions/status-line';
import { ME_BODY, rolesBody } from './exception-access-fixtures';

// FEAT-EXC-02 Slice B, review round 10 (D10): every state shown for a request (403 lock, 401
// session end, error or unavailable) carries a non-empty lookup code from the moment it is shown.
// A 401 or 403 is decided at the status line with that request's own code: the header if present,
// else the request's own client fallback allocated when the request started. The body (a higher
// source) replaces it later through `replacesLookup`; a stalled body never leaves a state without
// a code. Table: request kind × status class × header present/absent × body stalled/code/none.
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
  storage.set('shipde_session_ref', 'tok-a');
});

type Kind = 'list' | 'me' | 'roles';
type StatusClass = 401 | 403 | 503 | 'off-contract' | 'network';
type Body = 'stalled' | 'code' | 'none';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

/** The answer under test is held open until `release`; the sibling access request answers 200. */
function stub(kind: Kind, status: StatusClass, header: boolean, body: Body) {
  let release = () => {};
  globalThis.fetch = (async (url: string) => {
    const path = String(url);
    const target = kind === 'list' ? '/exceptions' : `/${kind}`;
    if (!path.includes(target)) {
      const ok = path.endsWith('/me') ? ME_BODY : rolesBody(['shipment:track_exceptions']);
      return new Response(JSON.stringify(ok), { status: 200 });
    }
    if (status === 'network') throw new TypeError('Failed to fetch');
    const text = JSON.stringify(body === 'code' ? { meta: { correlation_id: 'corr-body' } } : {});
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        release = () => {
          controller.enqueue(new TextEncoder().encode(text));
          controller.close();
        };
      },
    });
    const headers = header ? { 'x-correlation-id': 'corr-hdr' } : undefined;
    return new Response(stream, { status: status === 'off-contract' ? 200 : status, headers });
  }) as typeof fetch;
  return () => release();
}

/** What the hook does with each 401 and 403: the lock (`nextLock`) and the session-end store. */
function screen() {
  const state: { locked: Locked | null; done: ListOutcome | AccessCheck | undefined } = {
    locked: null,
    done: undefined,
  };
  const handlers: DenialHandlers = {
    lock: (next) => {
      state.locked = nextLock(state.locked, next);
    },
    endSession: (lookup) =>
      reportSessionEnd('tok-a', lookup, () => storage.delete('shipde_session_ref')),
  };
  return { state, handlers };
}

/** The code the screen shows now: the lock's, the sign-in panel's, or the error panel's. */
function shown(state: ReturnType<typeof screen>['state']) {
  if (state.locked) {
    assert.equal(state.locked.error.correlationId, state.locked.lookup.correlationId);
    return { code: state.locked.error.correlationId, source: state.locked.error.source };
  }
  const ended = readSessionEnd();
  if (ended) return { code: ended.correlationId, source: ended.source };
  const error = state.done?.error;
  return error ? { code: error.correlationId, source: error.source } : null;
}

const kinds: Kind[] = ['list', 'me', 'roles'];
const statuses: StatusClass[] = [401, 403, 503, 'off-contract', 'network'];
const bodies: Body[] = ['stalled', 'code', 'none'];

for (const kind of kinds)
  for (const status of statuses)
    for (const header of status === 'network' ? [false] : [true, false])
      for (const body of status === 'network' ? (['none'] as Body[]) : bodies)
        test(`${kind} ${status} header=${header} body=${body}`, async () => {
          const release = stub(kind, status, header, body);
          const { state, handlers } = screen();
          const signal = new AbortController().signal;
          const run =
            kind === 'list'
              ? sendList('tok-a', { type: '', status: '' }, 1, signal, handlers)
              : checkAccess('tok-a', signal, handlers);
          void run.then((done) => {
            state.done = done;
          });
          await tick(); // the status line has arrived; the body has not
          const denial = status === 401 || status === 403;
          const atStatusLine = shown(state);
          if (denial) {
            assert.ok(atStatusLine, 'a 401 or 403 is shown at the status line');
            assert.ok(atStatusLine.code, 'with a non-empty lookup code');
            if (header) assert.deepEqual(atStatusLine, { code: 'corr-hdr', source: 'header' });
            else {
              assert.match(atStatusLine.code ?? '', UUID);
              assert.equal(atStatusLine.source, 'client');
            }
          } else if (status !== 'network') {
            assert.equal(atStatusLine, null, 'nothing is shown before the body decides');
          }
          if (body !== 'stalled') release();
          await tick();
          const after = shown(state);
          if (body === 'stalled' && status !== 'network') {
            assert.deepEqual(after, atStatusLine, 'a stalled body keeps the status-line state');
            return;
          }
          assert.ok(after?.code, 'the decided state has a non-empty lookup code');
          if (body === 'code') assert.deepEqual(after, { code: 'corr-body', source: 'body' });
          else if (denial) assert.deepEqual(after, atStatusLine, 'same request, same code');
          else if (header) assert.deepEqual(after, { code: 'corr-hdr', source: 'header' });
          else {
            assert.match(after.code ?? '', UUID);
            assert.equal(after.source, 'client');
          }
          if (state.done?.error) assert.ok(state.done.error.correlationId);
        });

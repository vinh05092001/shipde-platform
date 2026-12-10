import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { requestCase } from '@/features/finding-cases/finding-case-api';
import { FINDING, OWNER, caseBody, errorBody } from './finding-case-fixtures';

// FEAT-CAS-01 Slice B (D11, D13): the requests the case panel sends.
const storage = new Map<string, string>();
const events = new EventTarget();
Object.assign(globalThis, {
  window: {
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
    },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  },
});

let sent: { url: string; init: RequestInit }[] = [];
function respond(answer: () => Promise<Response>) {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return answer();
  }) as typeof fetch;
}
const signal = () => new AbortController().signal;

beforeEach(() => {
  storage.clear();
  storage.set('shipde_session_ref', OWNER.token);
  storage.set('shipde_merchant', JSON.stringify({ id: OWNER.merchantId }));
  sent = [];
});

test('AC-CAS-01-07: one GET of the finding case with the bearer token', async () => {
  respond(async () => Response.json(caseBody()));
  const outcome = await requestCase(OWNER, FINDING, 'GET', signal());
  assert.equal(outcome.kind, 'case');
  assert.equal(sent.length, 1);
  const [{ url, init }] = sent;
  assert.ok(url.endsWith(`/api/v1/findings/${FINDING}/case`));
  assert.equal(init.method, 'GET');
  assert.equal((init.headers as Record<string, string>).Authorization, 'Bearer session-token');
});

test('AC-CAS-01-08: the open is one POST without a body or Content-Type', async () => {
  respond(async () => Response.json(caseBody(), { status: 201 }));
  const outcome = await requestCase(OWNER, FINDING, 'POST', signal());
  assert.equal(outcome.created, true);
  const [{ init }] = sent;
  assert.equal(init.method, 'POST');
  assert.equal(init.body, undefined);
  assert.equal((init.headers as Record<string, string>)['Content-Type'], undefined);
});

test('D9: a path id is encoded, so it cannot leave the case route', async () => {
  respond(async () => Response.json(errorBody('RESOURCE_NOT_FOUND'), { status: 404 }));
  const outcome = await requestCase(OWNER, '../../admin?x=1', 'GET', signal());
  assert.equal(outcome.kind, 'not-found');
  assert.ok(sent[0].url.endsWith('/api/v1/findings/..%2F..%2Fadmin%3Fx%3D1/case'));
});

test('AC-CAS-01-10: a 401 for the stored session is `session` with its lookup code', async () => {
  respond(async () => Response.json(errorBody('SESSION_INVALID'), { status: 401 }));
  const outcome = await requestCase(OWNER, FINDING, 'GET', signal());
  assert.deepEqual(outcome, { kind: 'session', correlationId: 'corr-SESSION_INVALID' });
});

test('AC-CAS-01-10: nothing is sent for a session another tab replaced', async () => {
  respond(async () => Response.json(caseBody()));
  storage.set('shipde_session_ref', 'other-token');
  const outcome = await requestCase(OWNER, FINDING, 'POST', signal());
  assert.equal(outcome.kind, 'replaced');
  assert.equal(sent.length, 0);
});

test('AC-CAS-01-11: a network failure is unknown with the request lookup code', async () => {
  globalThis.fetch = (async () => {
    throw new TypeError('Failed to fetch');
  }) as unknown as typeof fetch;
  const outcome = await requestCase(OWNER, FINDING, 'POST', signal());
  assert.equal(outcome.kind, 'unknown');
  assert.match(outcome.correlationId, /^[0-9a-f-]{36}$/);
});

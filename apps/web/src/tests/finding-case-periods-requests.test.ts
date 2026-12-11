import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { requestPeriods } from '@/features/finding-cases/case-periods-api';
import { FINDING, OWNER, errorBody } from './finding-case-fixtures';
import { SHOWN, periodsBody } from './finding-case-periods-fixtures';

// FEAT-CAS-04 Slice B (D11, D13): the requests the periods section sends.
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
const headers = (i: number) => sent[i].init.headers as Record<string, string>;

beforeEach(() => {
  storage.clear();
  storage.set('shipde_session_ref', OWNER.token);
  storage.set('shipde_merchant', JSON.stringify({ id: OWNER.merchantId }));
  sent = [];
});

test('AC-CAS-04-07: one GET of the periods with the bearer token', async () => {
  respond(async () => Response.json(periodsBody()));
  const outcome = await requestPeriods(OWNER, SHOWN, null, signal());
  assert.equal(outcome.kind, 'periods');
  assert.equal(sent.length, 1);
  assert.ok(sent[0].url.endsWith(`/api/v1/findings/${FINDING}/case/periods`));
  assert.equal(sent[0].init.method, 'GET');
  assert.equal(headers(0).Authorization, 'Bearer session-token');
});

test('AC-CAS-04-08: the carry is one PUT of the month without a body or Content-Type', async () => {
  respond(async () => Response.json(periodsBody(['2026-12']), { status: 201 }));
  const outcome = await requestPeriods(OWNER, SHOWN, '2026-12', signal());
  assert.equal(outcome.created, true);
  assert.ok(sent[0].url.endsWith(`/api/v1/findings/${FINDING}/case/periods/2026-12`));
  assert.equal(sent[0].init.method, 'PUT');
  assert.equal(sent[0].init.body, undefined);
  assert.equal(headers(0)['Content-Type'], undefined);
});

test('D11: the finding id and the period are encoded into the path', async () => {
  respond(async () => Response.json(errorBody('RESOURCE_NOT_FOUND'), { status: 404 }));
  await requestPeriods(OWNER, { ...SHOWN, finding_id: '../x?y' }, '2026/12', signal());
  assert.ok(sent[0].url.endsWith('/api/v1/findings/..%2Fx%3Fy/case/periods/2026%2F12'));
});

test('AC-CAS-04-10: a 401 is `session` with its lookup code; a replaced session sends nothing', async () => {
  respond(async () => Response.json(errorBody('SESSION_INVALID'), { status: 401 }));
  const outcome = await requestPeriods(OWNER, SHOWN, '2026-12', signal());
  assert.deepEqual(outcome, { kind: 'session', correlationId: 'corr-SESSION_INVALID' });
  storage.set('shipde_session_ref', 'other-token');
  sent = [];
  assert.equal((await requestPeriods(OWNER, SHOWN, '2026-12', signal())).kind, 'replaced');
  assert.equal(sent.length, 0);
});

test('AC-CAS-04-11: a network failure is unknown with the request lookup code', async () => {
  globalThis.fetch = (async () => {
    throw new TypeError('Failed to fetch');
  }) as unknown as typeof fetch;
  const outcome = await requestPeriods(OWNER, SHOWN, '2026-12', signal());
  assert.equal(outcome.kind, 'unknown');
  assert.match(outcome.correlationId, /^[0-9a-f-]{36}$/);
});

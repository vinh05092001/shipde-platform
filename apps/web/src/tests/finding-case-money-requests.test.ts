import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { moneyNotice, requestMoney } from '@/features/finding-cases/case-money';
import { FINDING, OWNER, caseBody, errorBody } from './finding-case-fixtures';

// FEAT-CAS-02 Slice B (D10, D13): the PATCH the money form sends and how each answer reads.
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
function respond(status: number, body: unknown) {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return Response.json(body, { status });
  }) as typeof fetch;
}

beforeEach(() => {
  storage.clear();
  storage.set('shipde_session_ref', OWNER.token);
  storage.set('shipde_merchant', JSON.stringify({ id: OWNER.merchantId }));
  sent = [];
});

test('AC-CAS-02-06: one PATCH of the money route with integer levels and the bearer token', async () => {
  respond(200, caseBody({ verified_vnd: 1000000 }, 'corr-saved'));
  const outcome = await requestMoney(OWNER, FINDING, { verified_vnd: 1000000 });
  assert.equal(outcome.kind, 'case');
  assert.equal(outcome.findingCase?.verified_vnd, 1000000);
  assert.equal(moneyNotice(outcome)?.[0], 'money-saved');
  const [{ url, init }] = sent;
  assert.ok(url.endsWith(`/api/v1/findings/${FINDING}/case/money`));
  assert.equal(init.method, 'PATCH');
  assert.equal(init.body, '{"verified_vnd":1000000}');
  const headers = init.headers as Record<string, string>;
  assert.equal(headers.Authorization, 'Bearer session-token');
  assert.equal(headers['Content-Type'], 'application/json');
});

test('AC-CAS-02-08: each refusal has its own notice and lookup code, never server text', async () => {
  const cases: [number, string, string][] = [
    [409, 'CASE_CLOSED', 'money-closed'],
    [403, 'FORBIDDEN', 'money-forbidden'],
    [404, 'RESOURCE_NOT_FOUND', 'money-not-found'],
    [400, 'VALIDATION_ERROR', 'money-rejected'],
    [413, 'PAYLOAD_TOO_LARGE', 'money-rejected'],
    [409, 'CONFLICT', 'money-unknown'],
    [404, 'CASE_NOT_OPENED', 'money-unknown'],
    [503, 'SERVICE_UNAVAILABLE', 'money-unknown'],
  ];
  for (const [status, code, notice] of cases) {
    respond(status, errorBody(code));
    const outcome = await requestMoney(OWNER, FINDING, { accepted_vnd: 5 });
    assert.equal(outcome.correlationId, `corr-${code}`, code);
    const shown = moneyNotice(outcome);
    assert.equal(shown?.[0], notice, code);
    assert.ok(!shown?.join(' ').includes('internal detail'), code);
  }
});

test('AC-CAS-02-08: an off-contract 200 or a network failure is unknown', async () => {
  respond(200, { data: { id: 'x' }, meta: { correlation_id: 'corr-bad' } });
  assert.equal((await requestMoney(OWNER, FINDING, { accepted_vnd: 5 })).kind, 'unknown');
  globalThis.fetch = (async () => {
    throw new TypeError('Failed to fetch');
  }) as unknown as typeof fetch;
  const outcome = await requestMoney(OWNER, FINDING, { accepted_vnd: 5 });
  assert.equal(outcome.kind, 'unknown');
  assert.match(outcome.correlationId, /^[0-9a-f-]{36}$/);
});

test('AC-CAS-02-09: a 401 is `session` with its lookup code; no notice under the form', async () => {
  respond(401, errorBody('SESSION_INVALID'));
  const outcome = await requestMoney(OWNER, FINDING, { verified_vnd: 1 });
  assert.deepEqual(outcome, { kind: 'session', correlationId: 'corr-SESSION_INVALID' });
  assert.equal(moneyNotice(outcome), null);
});

test('AC-CAS-02-09: nothing is sent for a session another tab replaced', async () => {
  respond(200, caseBody());
  storage.set('shipde_session_ref', 'other-token');
  const outcome = await requestMoney(OWNER, FINDING, { verified_vnd: 1 });
  assert.equal(outcome.kind, 'replaced');
  assert.equal(sent.length, 0);
});

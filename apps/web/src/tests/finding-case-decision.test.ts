import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  type CaseState,
  decisionNotice,
  decisionsFrom,
  noDecisionReason,
  requestDecision,
} from '@/features/finding-cases/case-decisions';
import { publishCaseOutcome, subscribeCaseOutcome } from '@/features/finding-cases/case-updates';
import { CASE_STATES } from '@/features/finding-cases/finding-case-api';
import { FINDING, OWNER, caseBody, errorBody } from './finding-case-fixtures';

// FEAT-CAS-03 Slice B (D9–D13): the decisions the case panel offers and sends.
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
const respond = (status: number, body: unknown) => {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return Response.json(body, { status });
  }) as typeof fetch;
};
const signal = () => new AbortController().signal;
const ACCEPT = { from: 'SUBMITTED', to: 'CARRIER_ACCEPTED_FULL' } as const;
const decide = () => requestDecision(OWNER, FINDING, ACCEPT, signal());

beforeEach(() => {
  storage.clear();
  storage.set('shipde_session_ref', OWNER.token);
  storage.set('shipde_merchant', JSON.stringify({ id: OWNER.merchantId }));
  sent = [];
});

test('AC-CAS-03-08: exactly the A1 D2 edges leaving each state are offered', () => {
  const offered = Object.fromEntries(
    CASE_STATES.map((s) => [s, decisionsFrom(s as CaseState).map((d) => d.to)])
  );
  assert.deepEqual(offered, {
    SUSPECTED: ['INTERNALLY_VERIFIED', 'NEEDS_DATA', 'DISMISSED'],
    NEEDS_DATA: ['SUSPECTED'],
    INTERNALLY_VERIFIED: ['READY_TO_SUBMIT'],
    DISMISSED: [],
    READY_TO_SUBMIT: ['SUBMITTED'],
    SUBMITTED: ['CARRIER_ACCEPTED_FULL', 'CARRIER_ACCEPTED_PARTIAL', 'CARRIER_REJECTED'],
    CARRIER_ACCEPTED_FULL: ['ACCEPTED_UNPAID'],
    CARRIER_ACCEPTED_PARTIAL: ['SUPPLEMENTING', 'ACCEPTED_UNPAID'],
    CARRIER_REJECTED: ['SUPPLEMENTING', 'CLOSED_UNRECOVERED'],
    SUPPLEMENTING: ['SUBMITTED'],
    ACCEPTED_UNPAID: [],
    PARTIALLY_RECOVERED: [],
    RECOVERED_FULL: [],
    CLOSED_RECOVERED: [],
    CLOSED_UNRECOVERED: [],
  });
  assert.match(noDecisionReason('CLOSED_UNRECOVERED'), /đã đóng/);
  assert.match(noDecisionReason('ACCEPTED_UNPAID'), /khoản thu hồi/);
});

test('AC-CAS-03-09: one POST with JSON { from, to }; a 200 in `to` is the recorded case', async () => {
  respond(200, caseBody({ status: 'CARRIER_ACCEPTED_FULL' }));
  const outcome = await decide();
  assert.equal(outcome.kind, 'case');
  assert.equal(outcome.findingCase?.status, 'CARRIER_ACCEPTED_FULL');
  assert.equal(sent.length, 1);
  const [{ url, init }] = sent;
  assert.ok(url.endsWith(`/api/v1/findings/${FINDING}/case/transitions`));
  assert.equal(init.method, 'POST');
  assert.equal(init.body, JSON.stringify(ACCEPT));
  const headers = init.headers as Record<string, string>;
  assert.equal(headers.Authorization, 'Bearer session-token');
  assert.equal(headers['Content-Type'], 'application/json');
  assert.deepEqual(decisionNotice(outcome, ACCEPT.to)?.[1], 'Đã ghi quyết định');
});

test('AC-CAS-03-10: the two 409 codes are a stale view and a refused edge', async () => {
  respond(409, errorBody('CASE_STATE_CHANGED'));
  assert.deepEqual(await decide(), { kind: 'stale', correlationId: 'corr-CASE_STATE_CHANGED' });
  respond(409, errorBody('TRANSITION_NOT_ALLOWED'));
  assert.equal((await decide()).kind, 'not-allowed');
  respond(409, errorBody('CONFLICT'));
  assert.equal((await decide()).kind, 'unknown');
});

test('AC-CAS-03-11: 403, 404, 400, 401 and a replaced session; server text never shown', async () => {
  const cases: [number, string, string][] = [
    [403, 'FORBIDDEN', 'forbidden'],
    [404, 'RESOURCE_NOT_FOUND', 'not-found'],
    [404, 'CASE_NOT_OPENED', 'not-found'],
    [400, 'VALIDATION_ERROR', 'rejected'],
    [401, 'SESSION_INVALID', 'session'],
  ];
  for (const [status, code, kind] of cases) {
    respond(status, errorBody(code));
    const outcome = await decide();
    assert.deepEqual(outcome, { kind, correlationId: `corr-${code}` });
    const notice = decisionNotice(outcome, ACCEPT.to);
    assert.equal(notice === null, kind === 'session');
    assert.ok(!notice?.join(' ').includes('internal detail'));
  }
  storage.set('shipde_session_ref', 'other-token');
  sent = [];
  assert.equal((await decide()).kind, 'replaced');
  assert.equal(sent.length, 0);
});

test('AC-CAS-03-12: 5xx, network failure and off-contract answers are unknown', async () => {
  const unknowns: [number, unknown][] = [
    [503, errorBody('UNAVAILABLE')],
    [200, caseBody({ status: 'SUBMITTED' })], // a case not in the decided state
    [201, caseBody({ status: 'CARRIER_ACCEPTED_FULL' })], // not an answer of this operation
    [200, { data: { id: 'x' }, meta: { correlation_id: 'c' } }],
  ];
  for (const [status, body] of unknowns) {
    respond(status, body);
    assert.equal((await decide()).kind, 'unknown', `status ${status}`);
  }
  globalThis.fetch = (async () => {
    throw new TypeError('Failed to fetch');
  }) as unknown as typeof fetch;
  const outcome = await decide();
  assert.equal(outcome.kind, 'unknown');
  assert.match(outcome.correlationId, /^[0-9a-f-]{36}$/);
  assert.match(decisionNotice(outcome, ACCEPT.to)?.[2] ?? '', /an toàn/);
});

test('AC-CAS-03-09: a decision outcome reaches the mounted panel of its finding only', () => {
  const seen: string[] = [];
  const stop = subscribeCaseOutcome(FINDING.toUpperCase(), (o) => seen.push(o.correlationId));
  publishCaseOutcome(FINDING, { kind: 'case', correlationId: 'mine' });
  publishCaseOutcome('99999999-9999-4999-8999-999999999999', { kind: 'case', correlationId: 'x' });
  stop();
  publishCaseOutcome(FINDING, { kind: 'case', correlationId: 'after-unmount' });
  assert.deepEqual(seen, ['mine']);
});

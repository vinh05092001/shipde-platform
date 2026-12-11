import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { SessionAnswer } from '@/features/claim-policies/session-request';
import {
  recordOutcomeOf,
  recordStep,
  type StepCommand,
} from '@/features/claim-tracking/record-step-api';
import { RECORD_MESSAGES } from '@/features/claim-tracking/record-view';
import { CLAIM, partial, reference, supplement } from './claim-tracking-fixture';

// FEAT-CLM-04 Slice B2 (D18-D20): the POST the section sends and every answer to it.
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
const OWNER = { token: 'session-token', merchantId: 'shop-a' };
const KEY = 'a'.repeat(32);
const SECRET = 'internal detail: claim_tracking_events on db-host-7';
let sent: { url: string; init: RequestInit }[] = [];
const respond = (answer: () => Promise<Response>) => {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return answer();
  }) as typeof fetch;
};
beforeEach(() => {
  storage.clear();
  storage.set('shipde_session_ref', OWNER.token);
  storage.set('shipde_merchant', JSON.stringify({ id: OWNER.merchantId }));
  sent = [];
});

const REF: StepCommand = { kind: 'CARRIER_REFERENCE', carrier_reference: 'GHN-CLM/2026.001' };
const PARTIAL: StepCommand = {
  kind: 'CARRIER_RESPONSE',
  outcome: 'ACCEPTED_PARTIAL',
  accepted_amount: 150000,
};
const answered = (status: number, body: unknown, header: string | null = null): SessionAnswer => ({
  outcome: 'answered',
  status,
  body,
  headerCorrelation: header,
});
const ok = (data: unknown, replayed = false) => ({
  data,
  meta: { correlation_id: 'corr-200', replayed },
});
const error = (status: number, code: string, fields?: unknown) =>
  answered(status, {
    error: { code, message: SECRET, retryable: false, ...(fields ? { fields } : {}) },
    meta: { correlation_id: `corr-${code}` },
  });

test('AC-CLM-04-17: one POST with the closed body, the bearer token and the key', async () => {
  respond(async () => Response.json(ok(partial)));
  const outcome = await recordStep(OWNER, CLAIM, PARTIAL, KEY);
  assert.equal(outcome.kind, 'recorded');
  assert.equal(sent.length, 1);
  const [{ url, init }] = sent;
  assert.ok(url.endsWith(`/api/v1/claims/${CLAIM}/tracking-events`));
  assert.equal(init.method, 'POST');
  assert.equal(
    init.body,
    '{"kind":"CARRIER_RESPONSE","outcome":"ACCEPTED_PARTIAL","accepted_amount":150000}'
  );
  const headers = init.headers as Record<string, string>;
  assert.equal(headers['Idempotency-Key'], KEY);
  assert.equal(headers.Authorization, 'Bearer session-token');
});

test('AC-CLM-04-18: the step sent is recorded; a replay; an off-contract 200 is unknown', () => {
  const recorded = recordOutcomeOf(answered(200, ok(reference)), CLAIM, REF, 'f');
  assert.equal(recorded.kind, 'recorded');
  assert.equal(recorded.event?.carrier_reference, REF.carrier_reference);
  assert.equal(recorded.replayed, false);
  const replay = recordOutcomeOf(
    answered(200, ok(supplement, true)),
    CLAIM,
    { kind: 'SUPPLEMENT' },
    'f'
  );
  assert.equal(replay.kind, 'recorded');
  assert.equal(replay.replayed, true);
  const offContract = [
    ok({ ...reference, claim_id: '22222222-2222-4222-8222-222222222222' }),
    ok({ ...reference, carrier_reference: 'GHN-OTHER' }),
    ok(partial),
    ok({ ...reference, extra: 1 }),
    { ...ok(reference), extra: 1 },
    { data: reference, meta: { correlation_id: 'c' } },
  ];
  for (const body of offContract)
    assert.equal(recordOutcomeOf(answered(200, body), CLAIM, REF, 'f').kind, 'unknown');
  const otherTotal = ok({ ...partial, accepted_amount: 100000 });
  assert.equal(recordOutcomeOf(answered(200, otherTotal), CLAIM, PARTIAL, 'f').kind, 'unknown');
});

test('AC-CLM-04-19: each D3-D5 refusal is its own state; server text never shown', () => {
  const cases = [
    [error(409, 'CLAIM_REFERENCE_ALREADY_SET'), 'reference-set'],
    [error(409, 'CLAIM_REFERENCE_REQUIRED'), 'reference-required'],
    [error(409, 'CLAIM_INCOMPLETE'), 'incomplete'],
    [error(409, 'CLAIM_ACCEPTANCE_DECREASE'), 'decrease'],
    [error(409, 'INVALID_STATE_TRANSITION'), 'state'],
    [error(409, 'IDEMPOTENCY_CONFLICT'), 'key-conflict'],
    [
      error(400, 'VALIDATION_ERROR', [{ field: 'accepted_amount', code: 'OUT_OF_RANGE' }]),
      'out-of-range',
    ],
    [error(400, 'VALIDATION_ERROR', [{ field: 'carrier_reference', code: 'INVALID' }]), 'rejected'],
    [error(413, 'PAYLOAD_TOO_LARGE'), 'rejected'],
  ] as const;
  for (const [answer, kind] of cases) {
    const outcome = recordOutcomeOf(answer, CLAIM, PARTIAL, 'f');
    assert.equal(outcome.kind, kind);
    assert.match(outcome.correlationId, /^corr-/);
  }
  for (const [, title, detail] of Object.values(RECORD_MESSAGES))
    assert.ok(!title.includes(SECRET) && !detail.includes(SECRET));
});

test('AC-CLM-04-20: unknown, locked, session and replaced answers', async () => {
  for (const answer of [
    error(409, 'CONFLICT'),
    error(500, 'INTERNAL_ERROR'),
    answered(502, null, 'hdr'),
  ])
    assert.equal(recordOutcomeOf(answer, CLAIM, REF, 'f').kind, 'unknown');
  assert.equal(recordOutcomeOf(error(403, 'FORBIDDEN'), CLAIM, REF, 'f').kind, 'forbidden');
  assert.equal(
    recordOutcomeOf(error(404, 'RESOURCE_NOT_FOUND'), CLAIM, REF, 'f').kind,
    'not-found'
  );
  const expired: SessionAnswer = { ...error(401, 'SESSION_INVALID'), outcome: 'expired' };
  assert.deepEqual(recordOutcomeOf(expired, CLAIM, REF, 'f'), {
    kind: 'session',
    correlationId: 'corr-SESSION_INVALID',
  });
  const replaced: SessionAnswer = {
    outcome: 'replaced',
    status: null,
    body: null,
    headerCorrelation: null,
    sent: true,
  };
  assert.deepEqual(recordOutcomeOf(replaced, CLAIM, REF, 'f'), {
    kind: 'replaced',
    correlationId: 'f',
    sent: true,
  });
  // A network failure for the still-stored session is unknown; the retry resends the same body.
  respond(async () => {
    throw new TypeError('network');
  });
  assert.equal((await recordStep(OWNER, CLAIM, REF, KEY)).kind, 'unknown');
  respond(async () => Response.json(ok(reference)));
  assert.equal((await recordStep(OWNER, CLAIM, REF, KEY)).kind, 'recorded');
  assert.equal(sent[0].init.body, sent[1].init.body);
  const keys = sent.map((s) => (s.init.headers as Record<string, string>)['Idempotency-Key']);
  assert.deepEqual(keys, [KEY, KEY]);
});

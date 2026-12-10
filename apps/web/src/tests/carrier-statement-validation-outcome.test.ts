import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { SessionAnswer } from '@/features/claim-policies/session-request';
import { loadValidation, validationOutcomeOf } from '@/features/carrier-statements/validation-api';
import { VALIDATION_MESSAGES } from '@/features/carrier-statements/validation-labels';
import { blockedReport, IMPORT, ok } from './carrier-statement-validation-fixture';

// FEAT-IMP-02 Slice B1 (D14, D17): the read and every answer to it.
const storage = new Map<string, string>();
const events = new EventTarget();
Object.assign(globalThis, {
  window: {
    localStorage: { getItem: (k: string) => storage.get(k) ?? null },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  },
});
const OWNER = { token: 'session-token', merchantId: 'shop-a' };
const SECRET = 'internal detail: relation carrier_statement_import_lines on db-host-7';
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

const answered = (status: number, body: unknown, header: string | null = null): SessionAnswer => ({
  outcome: 'answered',
  status,
  body,
  headerCorrelation: header,
});
const error = (code: string) => ({
  error: { code, message: SECRET, retryable: false },
  meta: { correlation_id: `corr-${code}` },
});

test('AC-IMP-02-11: an on-contract 200 is loaded; an off-contract one is unknown', () => {
  const loaded = validationOutcomeOf(answered(200, ok(blockedReport())), IMPORT, 'f');
  assert.equal(loaded.kind, 'loaded');
  assert.equal(loaded.correlationId, 'corr-200');
  assert.equal(loaded.report?.status, 'BLOCKED');
  const off = validationOutcomeOf(
    answered(200, ok(blockedReport({ promotable: true }))),
    IMPORT,
    'f'
  );
  assert.deepEqual(off, { kind: 'unknown', correlationId: 'corr-200' });
});

test('AC-IMP-02-11: 401, 403, 404, replaced, and the rest reloadable; never server text', () => {
  const kinds: [SessionAnswer, string][] = [
    [
      { outcome: 'expired', status: 401, body: error('SESSION_INVALID'), headerCorrelation: null },
      'session',
    ],
    [{ outcome: 'replaced', status: null, body: null, headerCorrelation: null }, 'replaced'],
    [answered(403, error('FORBIDDEN')), 'forbidden'],
    [answered(404, error('RESOURCE_NOT_FOUND')), 'not-found'],
    [answered(400, error('VALIDATION_ERROR')), 'unknown'],
    [answered(409, error('CONFLICT')), 'unknown'],
    [answered(500, error('INTERNAL_ERROR')), 'unknown'],
    [answered(503, error('SERVICE_UNAVAILABLE')), 'unknown'],
  ];
  for (const [answer, kind] of kinds) {
    const outcome = validationOutcomeOf(answer, IMPORT, 'client-1');
    assert.equal(outcome.kind, kind, String(answer.status));
    assert.equal(outcome.report, undefined);
  }
  assert.equal(
    validationOutcomeOf(answered(403, error('FORBIDDEN')), IMPORT, 'f').correlationId,
    'corr-FORBIDDEN'
  );
  assert.equal(
    validationOutcomeOf(answered(502, null, 'hdr-1'), IMPORT, 'f').correlationId,
    'hdr-1'
  );
  assert.equal(
    validationOutcomeOf(answered(502, 'x'), IMPORT, 'client-1').correlationId,
    'client-1'
  );
  assert.equal(VALIDATION_MESSAGES.unknown.canReload, true);
  for (const kind of ['session', 'forbidden', 'not-found', 'replaced'] as const)
    assert.equal(VALIDATION_MESSAGES[kind].canReload, false, kind);
  for (const message of Object.values(VALIDATION_MESSAGES))
    assert.ok(!message.title.includes(SECRET) && !message.detail.includes(SECRET));
});

test('AC-IMP-02-12: one GET to the validation path, id encoded, bearer token, no body', async () => {
  respond(async () => Response.json(ok(blockedReport()), { status: 200 }));
  const outcome = await loadValidation(OWNER, IMPORT, new AbortController().signal);
  assert.equal(outcome.kind, 'loaded');
  assert.equal(sent.length, 1);
  const [{ url, init }] = sent;
  assert.ok(url.endsWith(`/api/v1/carrier-statements/imports/${IMPORT}/validation`));
  assert.equal(init.method, 'GET');
  assert.equal(init.body, undefined);
  assert.equal(init.cache, 'no-store');
  assert.equal((init.headers as Record<string, string>).Authorization, 'Bearer session-token');
  sent = [];
  await loadValidation(OWNER, '../x?y', new AbortController().signal);
  assert.ok(sent[0].url.endsWith('/api/v1/carrier-statements/imports/..%2Fx%3Fy/validation'));
});

test('AC-IMP-02-12: nothing is sent for a replaced session; a network failure is unknown', async () => {
  respond(async () => Response.json(ok(blockedReport())));
  storage.set('shipde_session_ref', 'another-sign-in');
  const replaced = await loadValidation(OWNER, IMPORT, new AbortController().signal);
  assert.equal(replaced.kind, 'replaced');
  assert.equal(sent.length, 0);
  storage.set('shipde_session_ref', OWNER.token);
  respond(async () => {
    throw new TypeError('network down');
  });
  const lost = await loadValidation(OWNER, IMPORT, new AbortController().signal);
  assert.equal(lost.kind, 'unknown');
  assert.match(lost.correlationId, /^[0-9a-f-]{36}$/);
});

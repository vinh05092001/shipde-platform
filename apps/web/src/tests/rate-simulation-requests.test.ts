import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  RateSimulationApiError,
  fetchRateSimulation,
} from '@/features/rate-simulation/simulation-api';
import { body, gx03, gx03Query } from './rate-simulation-fixture';

// FEAT-RATE-05 Slice B1 (D14, D16): one GET with only the checked example; each failure is a fixed
// kind with a correlation id and no server text.
const storage = new Map<string, string>([
  ['shipde_session_ref', 'session-token'],
  ['shipde_merchant', JSON.stringify({ id: 'shop-a' })],
]);
const events = new EventTarget();
Object.assign(globalThis, {
  window: {
    localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: () => {} },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  },
});
const OWNER = { token: 'session-token', merchantId: 'shop-a' };
const SECRET = 'internal detail: relation rate_contract_versions on db-host-7';
const urls: string[] = [];

function serve(status: number, json: unknown) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return new Response(JSON.stringify(json), { status });
  }) as typeof fetch;
}

const failure = (status: number, code: string) => ({
  error: { code, message: SECRET, retryable: status >= 500 },
  meta: { correlation_id: `corr-${status}` },
});

test('AC-RATE-05-12: one GET carries the version id in the path and only the example', async () => {
  urls.length = 0;
  serve(200, body(gx03));
  const loaded = await fetchRateSimulation(OWNER, gx03Query, new AbortController().signal);
  assert.deepEqual(loaded, { simulation: gx03, correlationId: 'corr-sim' });
  assert.equal(urls.length, 1);
  const url = new URL(urls[0]);
  assert.equal(url.pathname, `/api/v1/rates/versions/${gx03Query.id}/simulation`);
  assert.equal(
    url.search,
    '?zone=INTRA_PROVINCE&actual_weight_g=3200&length_cm=10&width_cm=10&height_cm=10'
  );
});

test('AC-RATE-05-14: each answer is its own kind with the correlation id and no server text', async () => {
  const cases: [number, unknown, string, string][] = [
    [400, failure(400, 'VALIDATION_ERROR'), 'validation', 'corr-400'],
    [403, failure(403, 'FORBIDDEN'), 'forbidden', 'corr-403'],
    [404, failure(404, 'NOT_FOUND'), 'missing', 'corr-404'],
    [401, failure(401, 'UNAUTHENTICATED'), 'session', 'corr-401'],
    [503, failure(503, 'SERVICE_UNAVAILABLE'), 'unavailable', 'corr-503'],
    [
      200,
      body({ ...gx03, input: { ...gx03.input, actual_weight_g: 1 } }),
      'unavailable',
      'corr-sim',
    ],
  ];
  for (const [status, json, kind, correlation] of cases) {
    serve(status, json);
    const caught = await fetchRateSimulation(OWNER, gx03Query, new AbortController().signal).then(
      () => null,
      (error: unknown) => error
    );
    assert.ok(caught instanceof RateSimulationApiError, String(status));
    assert.equal(caught.kind, kind, String(status));
    assert.equal(caught.correlationId, correlation, String(status));
    assert.doesNotMatch(caught.message, /internal detail/);
  }
  globalThis.fetch = (async () => {
    throw new TypeError('network down');
  }) as typeof fetch;
  const offline = await fetchRateSimulation(OWNER, gx03Query, new AbortController().signal).then(
    () => null,
    (error: unknown) => error
  );
  assert.ok(offline instanceof RateSimulationApiError);
  assert.equal(offline.kind, 'unavailable');
  assert.ok(offline.correlationId.length > 0);
});

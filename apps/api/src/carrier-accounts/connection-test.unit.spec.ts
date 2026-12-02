import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classify, GhnProbe, type ProbeOutcome } from './carrier-probe';

test('AC-CAR-04-06 outcomes map to recorded results; only auth or shop denial invalidates', () => {
  const cases: [ProbeOutcome, string | null, string[], string | null][] = [
    [
      { kind: 'AUTHENTICATED', shops: ['7', '12345'] },
      null,
      ['AUTHENTICATE', 'SHOP_ACCESS'],
      'ACTIVE',
    ],
    [
      { kind: 'AUTHENTICATED', shops: ['7'] },
      'CARRIER_SHOP_NOT_GRANTED',
      ['AUTHENTICATE'],
      'INVALID',
    ],
    [{ kind: 'REJECTED' }, 'CARRIER_AUTH_REQUIRED', [], 'INVALID'],
    [{ kind: 'RATE_LIMITED' }, 'CARRIER_RATE_LIMITED', [], null],
    [{ kind: 'TIMEOUT' }, 'CARRIER_TIMEOUT', [], null],
    [{ kind: 'UNAVAILABLE' }, 'CARRIER_UNAVAILABLE', [], null],
    [{ kind: 'INVALID_RESPONSE' }, 'CARRIER_RESPONSE_INVALID', [], null],
  ];
  for (const [outcome, error_code, capabilities, next] of cases) {
    const status = error_code ? 'FAILED' : 'SUCCEEDED';
    assert.deepEqual(classify(outcome, '12345'), { status, error_code, capabilities, next });
  }
});

test('AC-CAR-04-07 GHN probe sends the token only to the configured endpoint and hides errors', async () => {
  const token = 'tok-' + 'x'.repeat(40);
  const sent: { url: string; init: RequestInit }[] = [];
  const reply = (status: number, body: unknown) => async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    if (body instanceof Error) throw body;
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  const signal = new AbortController().signal;
  const input = { environment: 'sandbox', token };
  const bases = { sandbox: 'https://ghn.test/api/', production: 'http://plain.test' };
  const shops = { code: 200, data: { shops: [{ _id: 12345, name: 'Shop', phone: '0900' }] } };
  const cases: [number, unknown, ProbeOutcome][] = [
    [200, shops, { kind: 'AUTHENTICATED', shops: ['12345'] }],
    [401, { message: token }, { kind: 'REJECTED' }],
    [429, {}, { kind: 'RATE_LIMITED' }],
    [502, {}, { kind: 'UNAVAILABLE' }],
    [400, {}, { kind: 'INVALID_RESPONSE' }],
    [200, 'not json', { kind: 'INVALID_RESPONSE' }],
    [0, new Error('connect ECONNREFUSED ' + token), { kind: 'UNAVAILABLE' }],
  ];
  for (const [status, body, expected] of cases) {
    const outcome = await new GhnProbe(bases, reply(status, body)).probe(input, signal);
    assert.deepEqual(outcome, expected);
    assert.ok(!JSON.stringify(outcome).includes(token));
  }
  assert.ok(sent.every((s) => s.url === 'https://ghn.test/api/v2/shop/all'));
  assert.equal((sent[0].init.headers as Record<string, string>).Token, token);
  const aborted = AbortSignal.abort();
  const timedOut = await new GhnProbe(bases, reply(0, new Error('aborted'))).probe(input, aborted);
  assert.deepEqual(timedOut, { kind: 'TIMEOUT' });
  // http, missing and unknown environments fail closed without a request.
  const before = sent.length;
  const probe = new GhnProbe(bases, reply(200, shops));
  assert.deepEqual(
    ['production', 'staging'].map((env) => probe.canProbe(env)),
    [false, false]
  );
  assert.deepEqual(await probe.probe({ ...input, environment: 'production' }, signal), {
    kind: 'UNAVAILABLE',
  });
  assert.equal(sent.length, before);
});

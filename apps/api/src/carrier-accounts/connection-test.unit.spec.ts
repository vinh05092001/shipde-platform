import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import { classify, GhnProbe, SHOP_PAGE_SIZE, type ProbeOutcome } from './carrier-probe';
import { CarrierVault } from './carrier-vault';
import type { Prepared } from './connection-test-input';
import { ConnectionTestService } from './connection-test.service';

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

test('GHN stops before requesting another page when support consent is withdrawn', async () => {
  let sent = 0;
  let checks = 0;
  const shops = Array.from({ length: SHOP_PAGE_SIZE }, (_, index) => ({ _id: String(index + 1) }));
  const probe = new GhnProbe({ sandbox: 'https://ghn.test' }, async () => {
    sent++;
    return Response.json({ code: 200, data: { shops } });
  });
  const outcome = await probe.probe(
    {
      environment: 'sandbox',
      token: randomUUID(),
      beforeRequest: async () => {
        if (++checks === 2) throw new Error('Grant withdrawn');
      },
    },
    new AbortController().signal
  );
  assert.equal(checks, 2);
  assert.equal(sent, 1);
  assert.deepEqual(outcome, { kind: 'UNAVAILABLE' });
});

/** Runs the A1 probe-and-record step against in-memory writes. */
async function manualTest(opts: { sealedBy: CarrierVault; current?: string }) {
  const merchantId = randomUUID();
  const probes: unknown[] = [];
  const probe: Prepared['probe'] = {
    canProbe: () => true,
    probe: async (input) => (probes.push(input), { kind: 'AUTHENTICATED', shops: ['12345'] }),
  };
  const p: Prepared = {
    probe,
    request: randomUUID(),
    account: {
      id: randomUUID(),
      carrier_code: 'GHN',
      status: 'ACTIVE',
      environment: 'sandbox',
      external_account_ref: '12345',
    },
    version: { id: randomUUID(), ciphertext: '' },
  };
  const address = { merchant_id: merchantId, account_id: p.account.id, version_id: p.version.id };
  p.version.ciphertext = opts.sealedBy.seal(address, 'ghn-' + 'k'.repeat(40));
  const writes: string[] = [];
  const tx = {
    $queryRaw: async () => [],
    carrierAccount: {
      updateMany: async () => (writes.push('transition'), { count: 1 }),
      findFirstOrThrow: async () => ({
        status: 'ACTIVE',
        environment: 'sandbox',
        encrypted_credentials: opts.current ?? p.version.id,
      }),
    },
    carrierTestRequest: {
      update: async (args: { data: Record<string, unknown> }) => (
        writes.push('request'),
        { id: p.request, account_id: p.account.id, operation: 'MANUAL', ...args.data }
      ),
    },
    auditLog: { create: async () => (writes.push('audit'), {}) },
  };
  const db = { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) };
  const registry = { record: async () => (writes.push('evidence'), 'STORED') };
  const service = new ConnectionTestService(
    db as unknown as PrismaService,
    {} as RbacService,
    vault,
    probe,
    registry as unknown as CapabilityRegistry
  );
  const caller = { merchantId, userId: randomUUID(), correlationId: randomUUID() };
  const run = (service as unknown as { run(c: typeof caller, p: Prepared): Promise<unknown> }).run;
  const view = (await run.call(service, caller, p)) as { result: { error_code: unknown } };
  return { writes, probes, view };
}

const vault = new CarrierVault(randomBytes(32));

test('AC-CAR-04-06 a manual test this instance cannot decrypt writes no capability evidence', async () => {
  const foreign = await manualTest({ sealedBy: new CarrierVault(randomBytes(32)) });
  assert.deepEqual(foreign.probes, []);
  assert.deepEqual(foreign.writes, ['request', 'audit']);
  assert.equal(foreign.view.result.error_code, 'CARRIER_UNAVAILABLE');
  const rotated = await manualTest({ sealedBy: vault, current: randomUUID() });
  assert.equal(rotated.probes.length, 1);
  assert.deepEqual(rotated.writes, ['request', 'audit']);
  const ran = await manualTest({ sealedBy: vault });
  assert.deepEqual(ran.writes, ['request', 'evidence', 'evidence', 'audit']);
});

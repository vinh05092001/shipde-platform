import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { rfc3339 } from './ghn-tracking-answer';
import { GhnTrackingSource } from './ghn-tracking-source';
import { fakeDb, poller, shipment } from './tracking-poll.support.spec';
import type { PollTarget } from './tracking-source';

/** FEAT-TRK-02 A2: GHN tracking adapter (D9-D12). No network, no database. */
const BASE = 'https://ghn.test/shiip/public-api/';
const DETAIL = 'https://ghn.test/shiip/public-api/v2/shipping-order/detail';
const MERCHANT = randomUUID();
const ACCOUNT = randomUUID();
const VERSION = randomUUID();
const target: PollTarget = Object.freeze({
  merchant_id: MERCHANT,
  carrier_account_id: ACCOUNT,
  carrier_code: 'GHN',
  tracking_code: 'LBK7XQ',
});

type Sent = { url: string; init: RequestInit };
type Setup = {
  account?: boolean;
  allowed?: boolean;
  openThrows?: boolean;
  fetchThrows?: boolean;
  response?: Response;
  pointer?: string | null;
  fetcher?: (url: string, init: RequestInit) => Promise<Response>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Postgres rejects a non-UUID text compared with a uuid column; the fake does the same. */
const uuidOnly = (where: Record<string, unknown>) => {
  for (const key of ['id', 'merchant_id', 'account_id']) {
    const value = where[key];
    if (typeof value === 'string' && !UUID.test(value)) {
      return Promise.reject(new Error(`invalid input syntax for type uuid: "${value}"`));
    }
  }
  return null;
};

function setup(options: Setup = {}) {
  const sent: Sent[] = [];
  const reads: Record<string, unknown>[] = [];
  const tx = {
    carrierAccount: {
      findFirst: (args: { where: Record<string, unknown> }) => {
        reads.push(args.where);
        const refused = uuidOnly(args.where);
        if (refused) return refused;
        const pointer = options.pointer === undefined ? VERSION : options.pointer;
        const row = { id: ACCOUNT, environment: 'sandbox', encrypted_credentials: pointer };
        return Promise.resolve(options.account === false ? null : row);
      },
    },
    carrierCredentialVersion: {
      findFirst: (args: { where: Record<string, unknown> }) =>
        uuidOnly(args.where) ?? Promise.resolve({ id: VERSION, ciphertext: 'sealed' }),
    },
  };
  const db = { $transaction: (run: (t: typeof tx) => unknown) => run(tx) };
  const checks: unknown[] = [];
  const registry = {
    check: (_tx: unknown, input: unknown) => {
      checks.push(input);
      return Promise.resolve(
        options.allowed === false
          ? { allowed: false as const, outcome: 'PARTNER_CONFIRMATION_REQUIRED' as const }
          : { allowed: true as const }
      );
    },
  };
  const vault = {
    configured: true,
    open: (address: { version_id: string }) => {
      if (options.openThrows) throw new Error('secret-bearing message');
      return `token-${address.version_id}`;
    },
  };
  const fetcher = (url: string, init: RequestInit) => {
    sent.push({ url, init });
    if (options.fetcher) return options.fetcher(url, init);
    if (options.fetchThrows) return Promise.reject(new Error(`echo ${JSON.stringify(init)}`));
    return Promise.resolve(options.response ?? json(200, answer([])));
  };
  const src = new GhnTrackingSource(
    db as never,
    registry as never,
    vault as never,
    { sandbox: BASE },
    fetcher
  );
  return { src, sent, reads, checks };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const answer = (log: unknown, order_code = 'LBK7XQ') => ({ code: 200, data: { order_code, log } });

async function trackWith(response: Response) {
  const { src } = setup({ response });
  const call = await src.prepare(target);
  assert.ok(call);
  return call(new AbortController().signal);
}

test('AC-TRK-02-08 GHN detail log becomes scans; unknown raw statuses stay unmapped', async () => {
  const log = [
    { status: 'ready_to_pick', updated_date: '2026-12-01T01:00:00Z' },
    { status: 'picked', updated_date: '2026-12-01T03:00:00.250+07:00' },
    { status: 'delivering', updated_date: '2026-12-02T08:30:00.000Z' },
  ];
  const { src, sent, checks } = setup({ response: json(200, answer(log)) });
  assert.deepEqual(src.carriers, ['GHN']);
  const call = await src.prepare(target);
  assert.ok(call);
  const result = await call(new AbortController().signal);
  assert.deepEqual(result, {
    kind: 'EVENTS',
    events: [
      {
        raw_status: 'ready_to_pick',
        status: 'PICKING',
        occurred_at: new Date(log[0].updated_date),
      },
      { raw_status: 'picked', status: null, occurred_at: new Date('2026-11-30T20:00:00.250Z') },
      {
        raw_status: 'delivering',
        status: 'OUT_FOR_DELIVERY',
        occurred_at: new Date(log[2].updated_date),
      },
    ],
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, DETAIL);
  assert.deepEqual(sent[0].init.headers, {
    'Content-Type': 'application/json',
    Token: `token-${VERSION}`,
  });
  assert.equal(sent[0].init.body, JSON.stringify({ order_code: 'LBK7XQ' }));
  assert.equal(sent[0].init.redirect, 'manual');
  assert.deepEqual(checks, [
    { merchant_id: MERCHANT, account_id: ACCOUNT, capability: 'TRACKING_POLL' },
  ]);
});

test('AC-TRK-02-09 no call without the shop own active account, capability and credential', async () => {
  for (const options of [{ account: false }, { allowed: false }, { openThrows: true }]) {
    const { src, sent } = setup(options);
    assert.equal(await src.prepare(target), null, JSON.stringify(options));
    assert.equal(sent.length, 0);
  }
  for (const pointer of ['', null, 'not-a-uuid', ` ${VERSION}`]) {
    const { src, sent } = setup({ pointer });
    assert.equal(await src.prepare(target), null, `credential pointer ${JSON.stringify(pointer)}`);
    assert.equal(sent.length, 0);
  }
  for (const bad of [{ merchant_id: '' }, { carrier_account_id: 'x' }]) {
    const { src, reads } = setup();
    assert.equal(await src.prepare({ ...target, ...bad }), null, JSON.stringify(bad));
    assert.equal(reads.length, 0, 'a malformed id never reaches a uuid lookup');
  }
  const { src, reads } = setup();
  await src.prepare(target);
  assert.equal(reads[0].merchant_id, MERCHANT, 'the account read is bound to the shipment shop');
  assert.equal(reads[0].status, 'ACTIVE');
  assert.equal(await src.prepare({ ...target, carrier_code: 'GHTK' }), null);
  assert.equal(await src.prepare({ ...target, tracking_code: 'bad code' }), null);
  const unset = new GhnTrackingSource({} as never, {} as never, { configured: false } as never, {
    sandbox: BASE,
  });
  assert.deepEqual(unset.carriers, [], 'no vault key: GHN is never scheduled');
  const insecure = new GhnTrackingSource({} as never, {} as never, { configured: true } as never, {
    sandbox: 'http://ghn.test',
  });
  assert.deepEqual(insecure.carriers, [], 'only an https endpoint is used');
});

test('AC-TRK-02-09 a refused prepare defers the shipment with no call, circuit or health', async () => {
  const row = shipment(randomUUID(), 'LBK7XQ');
  const fake = fakeDb([row]);
  const tracked: string[] = [];
  const src = {
    carriers: ['GHN' as const],
    prepare: () => Promise.resolve(null),
    track: () => {
      tracked.push('called');
      return Promise.resolve({ kind: 'UNAVAILABLE' as const });
    },
  };
  const { poller: p, health } = poller(src, fake.db);
  const out = await p.run();
  assert.deepEqual(out.outcomes, { DEFERRED: 1 });
  assert.deepEqual(tracked, []);
  assert.deepEqual(health, [], 'no call started, so no health record');
  assert.ok(fake.schedules[0].includes(6 * 60 * 60_000), 'deferred for the 6-hour cap');
  assert.ok(fake.schedules[0].includes(0), 'failure count unchanged');
});

test('AC-TRK-02-10 HTTP refusals, malformed or foreign answers and transport errors', async () => {
  const cases: [Response, string][] = [
    [json(401, {}), 'REJECTED'],
    [json(400, { code: 400, message: 'not found' }), 'NOT_FOUND'],
    [json(429, {}), 'RATE_LIMITED'],
    [json(502, {}), 'UNAVAILABLE'],
    [json(302, {}), 'INVALID_RESPONSE'],
    [json(200, answer([], 'OTHER1')), 'INVALID_RESPONSE'],
    [json(200, { code: 500, data: { order_code: 'LBK7XQ' } }), 'INVALID_RESPONSE'],
    [
      json(200, answer([{ status: 'delivered', updated_date: '2026-02-30T00:00:00Z' }])),
      'INVALID_RESPONSE',
    ],
    [json(200, answer([{ status: 'delivered' }])), 'INVALID_RESPONSE'],
    [json(200, answer({})), 'INVALID_RESPONSE'],
    [new Response('{"code":200', { status: 200 }), 'INVALID_RESPONSE'],
    [new Response('x'.repeat(1024 * 1024 + 1), { status: 200 }), 'INVALID_RESPONSE'],
    [new Response(new Uint8Array([0xff, 0xfe]), { status: 200 }), 'INVALID_RESPONSE'],
  ];
  for (const [response, kind] of cases) {
    assert.deepEqual(await trackWith(response), { kind }, `${response.status} -> ${kind}`);
  }
  assert.deepEqual(await trackWith(json(200, answer(null))), { kind: 'EVENTS', events: [] });
  const failing = setup({ fetchThrows: true });
  const call = await failing.src.prepare(target);
  assert.ok(call);
  assert.deepEqual(await call(new AbortController().signal), { kind: 'UNAVAILABLE' });
});

test('AC-TRK-02-09 an empty credential pointer defers the shipment 6 hours, no lease retry', async () => {
  const { src, sent } = setup({ pointer: '' });
  const fake = fakeDb([shipment(randomUUID(), 'LBK7XQ')]);
  const { poller: p, health } = poller(src, fake.db);
  const out = await p.run();
  assert.deepEqual(out.outcomes, { DEFERRED: 1 });
  assert.deepEqual(sent, []);
  assert.deepEqual(health, []);
  assert.ok(fake.schedules[0].includes(6 * 60 * 60_000), 'deferred for the 6-hour cap');
});

test('AC-TRK-02-10 a real fetch 302 is INVALID_RESPONSE and is never followed', async () => {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url ?? '');
    if (req.url === '/elsewhere') return res.end('{}');
    res.writeHead(302, { Location: '/elsewhere' }).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address() as AddressInfo;
    // The production init (method, headers, redirect mode) goes to the real global fetch.
    const local = (_url: string, init: RequestInit) => fetch(`http://127.0.0.1:${port}/d`, init);
    const { src } = setup({ fetcher: local });
    const call = await src.prepare(target);
    assert.ok(call);
    assert.deepEqual(await call(new AbortController().signal), { kind: 'INVALID_RESPONSE' });
    assert.deepEqual(hits, ['/d'], 'the redirect target is never requested');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('AC-TRK-02-10 RFC 3339 instants are strict', () => {
  assert.equal(rfc3339('2026-12-01T01:02:03+07:00')?.toISOString(), '2026-11-30T18:02:03.000Z');
  assert.equal(
    rfc3339('2026-12-01T01:02:03.1234567890Z')?.toISOString(),
    '2026-12-01T01:02:03.123Z',
    'RFC 3339 allows any number of fractional digits'
  );
  assert.equal(rfc3339('2026-12-01T01:02:03.9999999999999999999999Z')?.getUTCMilliseconds(), 999);
  for (const bad of [
    '2026-02-29T00:00:00Z',
    '2026-12-01T24:00:00Z',
    '2026-12-01T00:00:60Z',
    '2026-12-01 00:00:00Z',
    '2026-12-01T00:00:00+24:00',
    '2026-12-01T00:00:00',
    '2026-12-01T00:00:00.Z',
  ]) {
    assert.equal(rfc3339(bad), null, bad);
  }
});

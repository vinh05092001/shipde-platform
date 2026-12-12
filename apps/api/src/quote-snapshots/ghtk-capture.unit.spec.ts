import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { GhtkClient } from '../ghtk/ghtk-client';
import { GhtkQuoteCapture } from './ghtk-capture';
import { readEvidenceBody } from './quote-evidence';
import { quoteSelectionInput } from './quote-selection-input';
import { buildQuoteSnapshot } from './quote-snapshot';
import { body, failure, harness } from './quote-selection.unit-support';

const account = {
  id: 'account',
  merchant_id: 'shop',
  carrier_code: 'GHTK',
  environment: 'sandbox',
} as const;
const codes = { province: 'Hà Nội', district: 'Ba Đình', ward: 'Kim Mã', mapping_version: 'v' };
const { request } = quoteSelectionInput(body(), 'test');
const raw =
  '{ "success": true, "id":9007199254740993, "fee": {"delivery":true, "fee":23000,"insurance_fee":1200} }';

function setup(
  send: (url: string, init: RequestInit, token: string) => Promise<Response>,
  timeout?: number,
  padding = ''
) {
  const token = randomBytes(24).toString('hex');
  const source = randomBytes(18).toString('hex');
  const client = new GhtkClient(
    undefined,
    source,
    async (target, mutation, capability) => {
      assert.deepEqual(target, {
        carrier_account_id: account.id,
        merchant_id: account.merchant_id,
        carrier_code: 'GHTK',
        environment: 'sandbox',
      });
      assert.equal(mutation, false);
      assert.equal(capability, 'QUOTE');
      return { token: padding + token + padding, shopId: '' };
    },
    (url, init) => send(url, init, token),
    timeout
  );
  return new GhtkQuoteCapture(client, async () => ({
    ids: { origin: codes, destination: { ...codes, district: null } },
  }));
}

test('captures one credential-scoped fee GET and exact evidence for each supported service', async () => {
  for (const [service, transport] of [
    ['GHTK_ROAD', 'road'],
    ['GHTK_FLY', 'fly'],
    ['GHTK_STANDARD', null],
  ] as const) {
    let sent = '';
    let calls = 0;
    const client = setup(async (url, init, token) => {
      calls++;
      const path = new URL(url);
      assert.equal(path.pathname, '/services/shipment/fee');
      assert.equal(init.method, 'GET');
      assert.equal(init.body, undefined);
      assert.equal(new Headers(init.headers).get('Token'), token);
      assert.equal(path.searchParams.get('transport'), transport);
      assert.equal(path.searchParams.get('pick_province'), codes.province);
      assert.equal(path.searchParams.get('weight'), String(request.parcel.weight_gram));
      sent = path.search.slice(1);
      return new Response(raw);
    });
    const start = Date.now();
    const result = await client.capture(account, request, service, new AbortController().signal);
    assert.equal(result.kind, 'QUOTED');
    assert.equal(calls, 1);
    assert.equal(
      readEvidenceBody(result.exchange.request_body, 'request').body,
      JSON.stringify({ query: sent })
    );
    assert.equal(readEvidenceBody(result.exchange.response_body, 'response').body, raw);
    assert.equal(result.exchange.adapter_version, 'ghtk-fee-v1');
    assert.ok(
      result.exchange.received_at_ms >= start && result.exchange.received_at_ms <= Date.now()
    );
    assert.equal(result.leadtime, undefined);
    assert.equal(
      buildQuoteSnapshot(
        {
          merchant_id: randomUUID(),
          actor_user_id: randomUUID(),
          order_id: randomUUID(),
          carrier_account_id: randomUUID(),
          capture_key: randomUUID(),
          exchange: result.exchange,
          option: result.option,
        },
        Date.now()
      ).ok,
      true
    );
    assert.deepEqual(result.option, {
      service_code: service,
      total_fee_vnd: 24200,
      fees: [
        { code: 'BASE_FREIGHT', amount_vnd: 23000 },
        { code: 'INSURANCE_FEE', amount_vnd: 1200 },
      ],
      estimated_delivery_at: null,
    });
  }
});

test('an escaped credential in a duplicate JSON field leaves no quote exchange', async () => {
  const client = setup(async (_url, _init, token) => {
    const escaped = Array.from(
      token,
      (character) => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0')
    ).join('');
    return new Response(raw.replace(' }', `,"note":"${escaped}","n\\u006fte":"safe" }`));
  });
  const selection = harness((signal) => client.capture(account, request, 'GHTK_ROAD', signal));
  const error = await failure(selection.select('duplicate', body({ service_code: 'GHTK_ROAD' })));
  assert.deepEqual([error.status, error.code], [503, 'CARRIER_UNAVAILABLE']);
  assert.equal(selection.rows.length, 0);
});

test('credential values are rejected in nested strings and keys, including quoted escapes', async () => {
  for (const makeExtra of [
    (token: string) => ({ nested: [{ info: token }] }),
    (token: string) => ({ nested: [{ [token]: 'info' }] }),
    (token: string) => ({
      nested: [{ info: '\\u00' + token.charCodeAt(0).toString(16) + token.slice(1) }],
    }),
    (token: string) => ({
      nested: [{ info: '%FF%' + token.charCodeAt(0).toString(16) + token.slice(1) }],
    }),
  ]) {
    const client = setup(async (_url, _init, token) =>
      Response.json({ ...JSON.parse(raw), ...makeExtra(token) })
    );
    await assert.rejects(
      client.capture(account, request, 'GHTK_ROAD', new AbortController().signal)
    );
  }
});

for (const [encoding, encode] of [
  ['plain', (token: string) => token],
  ['nested percent', (token: string) => '%25' + token.charCodeAt(0).toString(16) + token.slice(1)],
  ['JSON escape', (token: string) => '\\u00' + token.charCodeAt(0).toString(16) + token.slice(1)],
  ['decoding limit', () => '\\u005cu005cu005cu005cu005cu004a'],
] as const) {
  test(`capture drops evidence for ${encoding} with a padded credential`, async () => {
    let responded = false;
    const client = setup(
      async (_url, init, token) => {
        const transmitted = new Headers(init.headers).get('Token');
        assert.ok(transmitted === token);
        responded = true;
        return Response.json({ ...JSON.parse(raw), nested: [{ echo: encode(transmitted) }] });
      },
      undefined,
      ' \t'
    );
    const selection = harness((signal) => client.capture(account, request, 'GHTK_ROAD', signal));
    const error = await failure(
      selection.select('unsafe-evidence', body({ service_code: 'GHTK_ROAD', total_fee_vnd: 24200 }))
    );
    assert.equal(responded, true);
    assert.deepEqual([error.status, error.code], [503, 'CARRIER_UNAVAILABLE']);
    assert.equal(selection.rows.length, 0);
  });
}

test('both carrier fee components must be exact integer VND before JSON rounding', async () => {
  const capture = (literal: string, field: 'fee' | 'insurance_fee') =>
    setup(
      async () => new Response(raw.replace(field === 'fee' ? '23000' : '1200', literal))
    ).capture(account, request, 'GHTK_ROAD', new AbortController().signal);
  for (const [field, fractional] of [
    ['fee', '23000.000000000001'],
    ['fee', '2.3000000000000001e4'],
    ['insurance_fee', '1199.99999999999999'],
    ['insurance_fee', '1e-400'],
  ] as const)
    await assert.rejects(capture(fractional, field), fractional);
  for (const integer of ['23000.000000000000', '2.3e4', '230000e-1', '0e-400']) {
    const result = await capture(integer, 'fee');
    assert.equal(result.kind, 'QUOTED', integer);
    assert.ok(
      result.option && typeof result.option === 'object' && 'total_fee_vnd' in result.option
    );
    assert.equal(result.option.total_fee_vnd, Number(integer) + 1200);
  }
});

test('refusals never yield a price and credential echoes never become evidence', async () => {
  const run = (send: Parameters<typeof setup>[0], service = 'GHTK_ROAD') =>
    setup(send).capture(account, request, service, new AbortController().signal);
  const reason = 'Hãng chưa phục vụ tuyến này';
  assert.deepEqual(
    await run(async () =>
      Response.json({ success: true, fee: { delivery: false, fee: 1, reason } })
    ),
    {
      kind: 'UNSUPPORTED',
      reason_code: 'ROUTE_NOT_SERVED',
      message: reason,
    }
  );
  for (const status of [401, 403])
    assert.deepEqual(await run(async () => new Response(null, { status })), {
      kind: 'ACCOUNT_ACTION_REQUIRED',
      reason_code: 'CARRIER_AUTH_REQUIRED',
    });
  assert.deepEqual(
    await run(async () => Response.json({ success: false, message: 'Token không hợp lệ' })),
    {
      kind: 'ACCOUNT_ACTION_REQUIRED',
      reason_code: 'CARRIER_AUTH_REQUIRED',
    }
  );
  for (const fee of [
    { fee: 100 },
    { fee: '100', insurance_fee: 0 },
    { fee: 100, insurance_fee: 0, extFees: [{ amount: 1 }] },
  ])
    await assert.rejects(
      run(async () => Response.json({ success: true, fee: { delivery: true, ...fee } }))
    );
  await assert.rejects(
    run(async (_url, _init, token) => Response.json({ ...JSON.parse(raw), echoed: token }))
  );
  assert.deepEqual(await run(async () => assert.fail('must not send'), 'GHTK_FAST'), {
    kind: 'UNSUPPORTED',
    reason_code: 'SERVICE_UNSUPPORTED',
  });
});

test('cancellation before send, during transport, and transport timeout fail rather than quote', async () => {
  await assert.rejects(
    setup(async () => assert.fail('must not send')).capture(
      account,
      request,
      'GHTK_ROAD',
      AbortSignal.abort()
    ),
    { name: 'AbortError' }
  );
  for (const outer of [true, false]) {
    const controller = new AbortController();
    let calls = 0;
    const client = setup(
      async (_url, init) => {
        calls++;
        if (outer) controller.abort();
        await sleep(70, undefined, { signal: init.signal! });
        return new Response(raw);
      },
      outer ? 1000 : 10
    );
    await assert.rejects(client.capture(account, request, 'GHTK_FLY', controller.signal));
    assert.equal(calls, 1);
  }
});

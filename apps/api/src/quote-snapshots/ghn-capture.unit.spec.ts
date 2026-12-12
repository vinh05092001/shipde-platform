import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import { GHN_STAGING } from '@shipde/config';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { APP_CONFIG } from '../config.token';
import { GhnClient } from '../ghn/ghn-client';
import { GhtkClient } from '../ghtk/ghtk-client';
import { quoteSelectionInput } from './quote-selection-input';
import { GhnQuoteCapture } from './ghn-capture';
import {
  QUOTE_CAPTURE_CLIENT,
  UnconfiguredQuoteCaptureClient,
  type QuoteCaptureClient,
} from './quote-capture-client';
import { QuoteSnapshotsModule } from './quote-snapshots.module';
import { body } from './quote-selection.unit-support';

const a = {
  merchant_id: 'shop',
  id: 'account',
  carrier_code: 'GHN',
  environment: 'sandbox',
} as const;
const codes = { mapping_version: 'v', province: '1', district: '2', ward: '03' };
const { request } = quoteSelectionInput(body(), 'test');
const raw = '{ "code":200, "data":{"service_fee":27000,"total":27000} }';
function setup(send: (url: string, init: RequestInit) => Promise<Response>) {
  const transport = new GhnClient(
    GHN_STAGING,
    async () => ({ token: randomBytes(18).toString('hex'), shopId: '123' }),
    send
  );
  return new GhnQuoteCapture(transport, async () => ({
    ids: { origin: codes, destination: codes },
  }));
}

test('captures the exact service, fee exchange and optional carrier leadtime', async () => {
  const bodies: string[] = [];
  const client = setup(async (url, init) => {
    bodies.push(String(init.body));
    assert.equal(JSON.parse(String(init.body)).service_id, 23);
    return url.endsWith('/fee')
      ? new Response(raw)
      : Response.json({ code: 200, data: { leadtime: 1893456000 } });
  });
  const result = await client.capture(a, request, 'GHN_23', new AbortController().signal);
  assert.equal(result.kind, 'QUOTED');
  assert.equal(result.exchange.request_body, bodies[0]);
  assert.equal(result.exchange.response_body, raw);
  assert.equal(result.leadtime?.request_body, bodies[1]);
  assert.equal(JSON.parse(result.leadtime!.response_body).data.leadtime, 1893456000);
  assert.equal(bodies.length, 2);
  assert.ok(result.exchange.adapter_version && result.exchange.received_at_ms <= Date.now());
  assert.deepEqual(result.option, {
    service_code: 'GHN_23',
    total_fee_vnd: 27000,
    fees: [{ code: 'BASE_FREIGHT', amount_vnd: 27000 }],
    estimated_delivery_at: '2030-01-01T00:00:00.000Z',
  });
});
test('distinguishes missing capture, carrier refusal, authentication and transport abort', async () => {
  const signal = new AbortController().signal;
  const client = setup(async () =>
    Response.json(
      { code: 400, code_message: 'VALIDATION_ERROR', message: 'Cân nặng không hợp lệ' },
      { status: 400 }
    )
  );
  for (const carrier_code of ['JT', 'GHTK', 'VIETTEL_POST'] as const)
    assert.deepEqual(await client.capture({ ...a, carrier_code }, request, 'X', signal), {
      kind: 'UNSUPPORTED',
      reason_code: 'CAPTURE_NOT_IMPLEMENTED',
    });
  assert.deepEqual(await client.capture(a, request, 'GHN_23', signal), {
    kind: 'UNSUPPORTED',
    reason_code: 'CARRIER_REJECTED',
    message: 'Cân nặng không hợp lệ',
  });
  const auth = setup(async () =>
    Response.json({ message: 'Tài khoản không có quyền' }, { status: 401 })
  );
  assert.deepEqual(await auth.capture(a, request, 'GHN_23', signal), {
    kind: 'ACCOUNT_ACTION_REQUIRED',
    reason_code: 'CARRIER_AUTH_REQUIRED',
    message: 'Tài khoản không có quyền',
  });
  const slow = setup(
    (_url, init) =>
      new Promise((_resolve, reject) =>
        init.signal!.addEventListener('abort', () => reject(new Error('aborted')))
      )
  );
  await assert.rejects(slow.capture(a, request, 'GHN_23', AbortSignal.timeout(10)));
});
test('a missing carrier leadtime keeps the quoted price and leaves ETA unknown', async () => {
  const client = setup(async (url) =>
    url.endsWith('/fee') ? new Response(raw) : new Response(null, { status: 503 })
  );
  const result = await client.capture(a, request, 'GHN_23', new AbortController().signal);
  assert.equal(result.kind, 'QUOTED');
  assert.equal(result.leadtime, undefined);
  assert.equal((result.option as { estimated_delivery_at: unknown }).estimated_delivery_at, null);
});
test('module routes independently to GHN and GHTK and preserves missing carrier behavior', async () => {
  for (const [ghn, ghtk, ready] of [
    [null, null, true],
    [{}, {}, false],
    [{ environment: 'sandbox' }, { canProbe: () => true }, true],
    [null, { canProbe: () => true }, true],
  ] as const) {
    const module = await Test.createTestingModule({ imports: [QuoteSnapshotsModule] })
      .overrideProvider(CarrierVault)
      .useValue({ ready })
      .overrideProvider(APP_CONFIG)
      .useValue({})
      .overrideProvider(GhnClient)
      .useValue(ghn)
      .overrideProvider(GhtkClient)
      .useValue(ghtk)
      .compile();
    try {
      const capture = module.get<QuoteCaptureClient>(QUOTE_CAPTURE_CLIENT);
      const signal = new AbortController().signal;
      if (!ready || (!ghn && !ghtk)) {
        assert.ok(capture instanceof UnconfiguredQuoteCaptureClient);
        continue;
      }
      const unsupported = { kind: 'UNSUPPORTED', reason_code: 'SERVICE_UNSUPPORTED' };
      if (ghn) {
        assert.deepEqual(await capture.capture(a, request, 'invalid', signal), unsupported);
      } else {
        await assert.rejects(capture.capture(a, request, 'invalid', signal));
      }
      assert.deepEqual(
        await capture.capture({ ...a, carrier_code: 'GHTK' }, request, 'invalid', signal),
        unsupported
      );
      assert.deepEqual(await capture.capture({ ...a, carrier_code: 'JT' }, request, 'X', signal), {
        kind: 'UNSUPPORTED',
        reason_code: 'CAPTURE_NOT_IMPLEMENTED',
      });
    } finally {
      await module.close();
    }
  }
});

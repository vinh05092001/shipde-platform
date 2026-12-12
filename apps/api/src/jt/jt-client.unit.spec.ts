import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { JT_SANDBOX, JT_PRODUCTION, redactSensitiveData } from '@shipde/config';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { MAX_LABEL_BYTES, normalizeCarrierLabel } from '../labels/label-carrier-gateway';
import { JtClient } from './jt-client';
import { normalizeCreate } from '../shipment-create/carrier-create-gateway';
import { createResult } from '../shipment-create/shipment-create-policy';
import { normalizeCancel, normalizeState } from '../shipment-cancel/cancel-gateway';
import { outcomeStatus } from '../shipment-cancel/cancel-store';
import { openJtShop } from './jt-credentials';
import { JtGateways } from './jt-gateways';
import { fixture, ok, pdf, platform, r, shop, signal, unknown } from './jt-test-fixture';

test('signs the UTF-8 JSON before form encoding and accepts a bounded PDF', async () => {
  const f = fixture(() => ok({ billCode: r.tracking_code, base64EncodeContent: pdf }));
  const before = Date.now();
  const label = normalizeCarrierLabel(await f.gateway.label(r, signal), r.tracking_code);
  assert.equal(label?.content_base64, pdf);
  const [call] = f.calls;
  assert.equal(call.url, JT_SANDBOX + '/webopenplatformapi/api/order/printOrder');
  assert.equal(call.init.method, 'POST');
  assert.equal(call.init.redirect, 'error');
  assert.equal(call.headers.get('content-type'), 'application/x-www-form-urlencoded');
  assert.equal(call.headers.get('apiAccount'), platform.JT_API_ACCOUNT);
  const time = Number(call.headers.get('timestamp'));
  assert.ok(time >= before && time <= Date.now());
  // Synthetic fixed vector calculated independently with Python hashlib and base64.
  assert.deepEqual(call.body, {
    txlogisticId: 'SDCREATE',
    ...shop,
    digest: 'IBTOxvk/y2HE3rLvn2VaKQ==',
  });
  assert.equal(call.headers.get('digest'), 'skk/J0W8TLPL3XHW25LOMg==');
});

test('unreadable platform credentials fail the create command before sending', async () => {
  let sends = 0;
  const client = new JtClient(
    platform,
    async () => shop,
    async () => {
      sends++;
      return ok({});
    },
    undefined,
    async () => {
      throw new Error('credential unavailable');
    }
  );
  const outcome = await new JtGateways(client).create(r);
  assert.deepEqual(createResult(normalizeCreate(outcome)), {
    status: 'CREATE_FAILED',
    failure_code: 'CARRIER_UNAVAILABLE',
    waybill_code: null,
  });
  assert.equal(sends, 0);
});

test('a stalled credential read hits the create deadline before any HTTP send', async () => {
  let reads = 0;
  let sends = 0;
  const client = new JtClient(
    platform,
    async () => shop,
    async () => {
      sends++;
      return ok({});
    },
    10,
    () => {
      reads++;
      return new Promise(() => {});
    }
  );
  const outcome = await Promise.race([
    new JtGateways(client).create(r),
    delay(500, 'credential read exceeded the request deadline', { ref: false }),
  ]);
  assert.deepEqual(outcome, {
    kind: 'NOT_SENT',
    failure_code: 'CARRIER_UNAVAILABLE',
  });
  assert.equal(reads, 1);
  assert.equal(sends, 0);
});

test('books the mapped parcel and cancels using the original booking reference', async () => {
  const f = fixture(() => ok({ billCode: r.tracking_code, txlogisticId: r.client_reference }));
  assert.deepEqual(await f.gateway.create(r), { kind: 'SUCCEEDED', waybill_code: r.tracking_code });
  const cancel = {
    ...r,
    create_reference: r.client_reference,
    client_reference: 'SDCANCEL',
    reason_code: 'SHOP_REQUEST',
  };
  assert.deepEqual(await f.gateway.cancel(cancel, signal), { kind: 'SUCCEEDED' });
  assert.deepEqual(
    f.calls.map((c) => new URL(c.url).pathname),
    ['/webopenplatformapi/api/order/addOrder', '/webopenplatformapi/api/order/cancelOrder']
  );
  const create = f.calls[0].body;
  assert.equal(create.txlogisticId, r.client_reference);
  assert.equal(create.weight, 0.55);
  assert.equal(create.codMoney, 20000);
  assert.equal(create.payType, 'CC_CASH');
  assert.deepEqual(create.receiver, {
    name: 'Receiver',
    mobile: '001',
    prov: 'Tỉnh B',
    area: 'Phường B',
    address: 'B',
  });
  assert.deepEqual(create.sender, {
    name: 'Sender',
    mobile: '000',
    prov: 'Tỉnh A',
    area: 'Phường A',
    address: 'A',
  });
  assert.equal(f.calls[1].body.txlogisticId, r.client_reference);
  assert.equal(f.calls[1].body.reason, 'SHOP_REQUEST');
  assert.equal((await f.gateway.cancel(r, signal)).kind, 'NOT_SENT');
  assert.equal((await f.gateway.create({ ...r, sender: null })).kind, 'NOT_SENT');
  assert.equal(f.calls.length, 2);
});

test('duplicate references, unfamiliar codes, mismatched receipts, 5xx and timeout stay unknown', async () => {
  for (const response of [
    Response.json({ code: 145002002 }),
    Response.json({ code: 12345 }),
    ok({ billCode: 'JT42', txlogisticId: 'different' }),
    ok({ billCode: platform.JT_PRIVATE_KEY }),
    Response.json({ code: 1, data: { billCode: 'JT42' } }, { status: 503 }),
    new Response('invalid'),
  ]) {
    const f = fixture(() => response);
    assert.deepEqual(await f.gateway.create(r), unknown);
    assert.equal(f.calls.length, 1);
  }
  const timeout = fixture(
    (init) =>
      new Promise((_resolve, reject) =>
        init.signal!.addEventListener('abort', () => reject(new Error(shop.password)), {
          once: true,
        })
      ),
    10
  );
  assert.deepEqual(await timeout.gateway.create(r), unknown);
  assert.equal(timeout.calls.length, 1);
});

test('D8: only the recognized scalar J&T rejection settles create and cancel', async () => {
  const cancel = { ...r, create_reference: r.client_reference, reason_code: 'OTHER' };
  for (const [code, status, rejected] of [
    [145003031, 422, true],
    ['145003031', 401, true],
    [[145003031], 400, false],
    ['processing', 403, false],
    [145002002, 400, false],
    [145003031, 503, false],
  ] as const) {
    const f = fixture(() => Response.json({ code, msg: shop.password }, { status }));
    const create = createResult(normalizeCreate(await f.gateway.create(r)));
    const stopped = outcomeStatus(normalizeCancel(await f.gateway.cancel(cancel, signal)));
    assert.equal(create.status, rejected ? 'CREATE_FAILED' : 'CREATE_OUTCOME_UNKNOWN');
    assert.equal(stopped.status, rejected ? 'REJECTED' : 'OUTCOME_UNKNOWN');
    assert.equal(f.calls.length, 2);
  }
  for (const reply of [
    () => new Response('malformed', { status: 401 }),
    () => Promise.reject(new DOMException('deadline', 'TimeoutError')),
  ]) {
    const f = fixture(reply);
    assert.deepEqual(await f.gateway.create(r), unknown);
    assert.deepEqual(await f.gateway.cancel(cancel, signal), unknown);
    assert.equal(f.calls.length, 2);
  }
});

test('D9: an echoed create reference must be a nonempty matching string to attach a waybill', async () => {
  for (const [sent, echo, accepted] of [
    [r.client_reference, {}, true],
    [r.client_reference, { txlogisticId: r.client_reference }, true],
    [r.client_reference, { txlogisticId: 'other' }, false],
    [r.client_reference, { txlogisticId: null }, false],
    [r.client_reference, { txlogisticId: 1 }, false],
    [r.client_reference, { txlogisticId: '' }, false],
    ['', { txlogisticId: '' }, false],
  ] as const) {
    const f = fixture(() => ok({ billCode: r.tracking_code, ...echo }));
    const result = createResult(
      normalizeCreate(await f.gateway.create({ ...r, client_reference: sent }))
    );
    assert.equal(result.status, accepted ? 'CREATED' : 'CREATE_OUTCOME_UNKNOWN');
    assert.equal(result.waybill_code, accepted ? r.tracking_code : null);
    assert.equal(f.calls.length, 1);
  }
});

test('D10: a permanently refused cancel trace goes to manual while a temporary refusal can be retried', async () => {
  const vault = new CarrierVault(Buffer.alloc(32, 7));
  for (const [config, refusal, expected] of [
    [{}, 'UNSUPPORTED', 'UNSUPPORTED'],
    [{ ...platform, JT_API_BASE_URL: JT_PRODUCTION }, 'UNSUPPORTED', 'UNSUPPORTED'],
    [platform, 'UNSUPPORTED', 'UNSUPPORTED'],
    [platform, 'PARTNER_CONFIRMATION_REQUIRED', 'UNSUPPORTED'],
    [platform, 'TEMPORARILY_UNAVAILABLE', 'UNKNOWN'],
  ] as const) {
    let checks = 0;
    let sent = 0;
    const tx = { carrierAccount: { findFirst: async () => ({}) } };
    const open = openJtShop(
      { $transaction: (work: (t: typeof tx) => unknown) => work(tx) } as never,
      vault,
      {
        check: async () => {
          checks++;
          return { allowed: false, outcome: refusal };
        },
      } as never
    );
    const jt = new JtClient(config, open, async () => {
      sent++;
      return ok({});
    });
    const state = await new JtGateways(jt).cancelState(r, signal);
    assert.equal(normalizeState(state).kind, expected);
    assert.equal(checks, config === platform ? 1 : 0);
    assert.equal(sent, 0);
  }
});

test('authentication failures suppress provider messages and never become a successful probe', async () => {
  for (const [code, status] of [
    [145003031, 200],
    [145003031, 422],
    [0, 401],
    [0, 403],
  ]) {
    const f = fixture(() => Response.json({ code, msg: shop.password }, { status }));
    assert.deepEqual(
      await f.gateway.create(r),
      code === 0
        ? unknown
        : {
            kind: 'REJECTED',
            failure_code: 'CARRIER_AUTH_REQUIRED',
          }
    );
    assert.deepEqual(
      await f.client.probe({ environment: 'sandbox', token: JSON.stringify(shop) }, signal),
      { kind: 'REJECTED' }
    );
  }
  const masked = redactSensitiveData({
    ...platform,
    ...shop,
    digest: 'signature',
    bizContent: 'body',
  });
  for (const secret of [...Object.values(platform), shop.password, 'signature', 'body'])
    assert.ok(!JSON.stringify(masked).includes(secret));
});

test('URL-only, oversized, wrong-waybill and malformed labels use the normalized fallback', async () => {
  const tooLarge = Buffer.alloc(MAX_LABEL_BYTES + 1);
  tooLarge.write('%PDF-');
  for (const data of [
    { urlContent: 'https://example.invalid/waybill/JT42.pdf' },
    { base64Content: Buffer.from('plain').toString('base64') },
    { base64Content: 'bad!' },
    { base64Content: tooLarge.toString('base64') },
    { billCode: 'JT43', fileContent: pdf },
  ]) {
    const f = fixture(() => ok(data));
    assert.equal(normalizeCarrierLabel(await f.gateway.label(r, signal), r.tracking_code), null);
    assert.equal(f.calls.length, 1);
  }
});

test('the full one MiB carrier label is accepted at the size boundary', async () => {
  const bytes = Buffer.alloc(MAX_LABEL_BYTES);
  bytes.write('%PDF-');
  const f = fixture(() => ok({ fileContent: bytes.toString('base64') }));
  assert.equal(
    normalizeCarrierLabel(await f.gateway.label(r, signal), r.tracking_code)?.byte_length,
    MAX_LABEL_BYTES
  );
});

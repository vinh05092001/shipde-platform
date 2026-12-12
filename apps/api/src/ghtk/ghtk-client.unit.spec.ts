import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { GHTK_STAGING, GHTK_PRODUCTION, validateConfig } from '@shipde/config';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { classify } from '../carrier-accounts/carrier-probe';
import { accountCredentials } from '../ghn/ghn-credentials';
import { MAX_LABEL_BYTES, normalizeCarrierLabel } from '../labels/label-carrier-gateway';
import { normalizeCancel } from '../shipment-cancel/cancel-gateway';
import { GhtkClient } from './ghtk-client';
import { buildResolution } from '../carrier-address-mapping/resolution';
import { createRequest } from '../shipment-create/shipment-create-account';
import { recipientAddress } from '../shipment-create/shipment-create-address';

const token = randomBytes(24).toString('hex');
const partner = 'test-partner';
const signal = new AbortController().signal;
const request = {
  merchant_id: randomUUID(),
  carrier_account_id: randomUUID(),
  carrier_code: 'GHTK',
  environment: 'sandbox',
  client_reference: 'SD1234',
  tracking_code: 'S1.AB.1234',
  weight_gram: 1250,
  declared_value_vnd: 20000,
  cod_vnd: 10000,
  length_cm: null,
  height_cm: null,
  width_cm: null,
  fee_payer: 'SHOP',
  note: null,
  pickup: {
    contact_name: 'Kho',
    contact_phone: '000',
    address_line: 'Kho A',
    district: 'Quận A',
    city: 'Tỉnh A',
    ward: 'Phường A',
  },
  recipient: {
    recipient_name: 'Khách',
    recipient_phone: '001',
    recipient_address: 'Nhà B',
    recipient_province: 'B',
    recipient_ward: 'C',
    items: [
      { name: 'Sách', quantity: 2 },
      { name: 'Hộp', quantity: 1 },
    ],
  },
  recipient_address: {
    mapping_version: 'test',
    province: 'Tỉnh B',
    district: 'Quận B',
    ward: 'Phường C',
  },
};
const feeRoute = {
  pick_province: request.pickup.city,
  pick_district: request.pickup.district,
  pick_ward: request.pickup.ward,
  pick_address: request.pickup.address_line,
  province: request.recipient_address.province,
  district: request.recipient_address.district,
  ward: request.recipient_address.ward,
  address: request.recipient.recipient_address,
};
const feeRequestBody = JSON.stringify({ query: new URLSearchParams(feeRoute).toString() });

type Send = (url: string, init: RequestInit) => Promise<Response>;
function fixture(reply: Send, source: string | undefined = partner) {
  const calls: { path: string; init: RequestInit }[] = [];
  const opened: { mutation: boolean; capability?: string }[] = [];
  const client = new GhtkClient(
    undefined,
    source,
    async (target, mutation, capability) => {
      assert.equal(target.merchant_id, request.merchant_id);
      opened.push({ mutation, capability });
      return { token, shopId: '' };
    },
    async (url, init) => {
      assert.ok(url.startsWith(GHTK_STAGING + '/'));
      assert.equal(new Headers(init.headers).get('Token'), token);
      assert.equal(new Headers(init.headers).get('X-Client-Source'), partner);
      assert.equal(init.redirect, 'error');
      assert.ok(init.signal);
      calls.push({ path: new URL(url).pathname, init });
      return reply(url, init);
    },
    30
  );
  return { client, calls, opened };
}

test('create maps the booked parcel, recipient, pickup, COD and stable reference', async () => {
  const f = fixture(async () =>
    Response.json({ success: true, order: { label: request.tracking_code } })
  );
  assert.deepEqual(await f.client.create(request), {
    kind: 'SUCCEEDED',
    waybill_code: request.tracking_code,
  });
  assert.equal(f.calls.length, 1);
  const [{ path, init }] = f.calls;
  assert.equal(path, '/services/shipment/order');
  assert.equal(init.method, 'POST');
  assert.deepEqual(JSON.parse(String(init.body)), {
    products: [{ name: 'Sách × 2, Hộp × 1', quantity: 1, weight: 1.25 }],
    order: {
      id: 'SD1234',
      pick_option: 'cod',
      pick_name: 'Kho',
      pick_tel: '000',
      pick_address: 'Kho A',
      pick_province: 'Tỉnh A',
      pick_district: 'Quận A',
      pick_ward: 'Phường A',
      name: 'Khách',
      tel: '001',
      address: 'Nhà B',
      province: 'Tỉnh B',
      district: 'Quận B',
      ward: 'Phường C',
      hamlet: 'Khác',
      pick_money: 10000,
      value: 20000,
      is_freeship: 1,
      note: '',
    },
  });
  assert.equal(f.opened[0].mutation, true);
  for (const input of [
    { ...request, pickup: null },
    { ...request, recipient_address: { ...request.recipient_address, ward: null } },
    { ...request, environment: 'production' },
    { ...request, service_code: 'GHTK_UNRECOGNIZED' },
    { ...request, selected_quote: { route: null, expires_at_ms: Date.now() + 60000 } },
  ])
    assert.equal((await f.client.create(input)).kind, 'NOT_SENT');
  assert.equal(f.calls.length, 1);
});

test('create refuses changed or missing street lines in the selected fee route', async () => {
  const f = fixture(async () => assert.fail('must not send'));
  const partial = new URLSearchParams(feeRoute);
  partial.delete('pick_address');
  for (const query of [
    partial,
    new URLSearchParams({ ...feeRoute, pick_address: 'Kho mới' }),
    new URLSearchParams({ ...feeRoute, address: 'Nhà mới' }),
  ]) {
    assert.deepEqual(
      await f.client.create({
        ...request,
        service_code: 'GHTK_ROAD',
        selected_quote: {
          route: null,
          expires_at_ms: Date.now() + 60_000,
          ghtk_fee_request_body: JSON.stringify({ query: query.toString() }),
        },
      }),
      { kind: 'NOT_SENT', failure_code: 'QUOTE_ROUTE_UNSUPPORTED' }
    );
  }
  assert.equal(f.opened.length, 0);
});

test('create rechecks captured quote expiry after opening credentials and before dispatch', async () => {
  const expires_at_ms = Date.now() + 40;
  let opened = false;
  let sent = false;
  const client = new GhtkClient(
    undefined,
    partner,
    async () => {
      opened = true;
      await sleep(Math.max(1, expires_at_ms - Date.now() + 5));
      return { token, shopId: '' };
    },
    async () => {
      sent = true;
      return new Response(null, { status: 503 });
    }
  );
  const outcome = await client.create({
    ...request,
    service_code: 'GHTK_ROAD',
    selected_quote: { route: null, expires_at_ms, ghtk_fee_request_body: feeRequestBody },
  });
  assert.equal(opened, true);
  assert.equal(sent, false);
  assert.deepEqual(outcome, { kind: 'NOT_SENT', failure_code: 'QUOTE_EXPIRED' });
});

test('booking resolves the shop warehouse and refuses an unresolved origin before dispatch', async () => {
  const warehouseId = randomUUID();
  const command = {
    id: randomUUID(),
    merchant_id: request.merchant_id,
    draft_id: randomUUID(),
    draft_version: 1,
  };
  const account = {
    id: request.carrier_account_id,
    carrier_code: 'GHTK',
    environment: 'sandbox',
    status: 'ACTIVE',
    permission_profile: 'ACTION',
    warehouse_id: null,
  };
  let resolves = true;
  const tx = {
    shipmentDraft: {
      findFirst: async () => ({
        order: {
          warehouse_id: 'origin-code',
          recipient_province_code: '48',
          recipient_district_code: null,
          recipient_ward_code: '20194',
        },
      }),
    },
    shipmentDraftVersion: {
      findFirst: async () => ({
        ...request,
        draft: { order: { ...request.recipient, warehouse_id: 'origin-code' } },
      }),
    },
    warehouse: {
      findMany: async ({ where }: { where: Record<string, unknown> }) => {
        assert.equal(where.merchant_id, request.merchant_id);
        return resolves ? [{ id: warehouseId, code: 'origin-code' }] : [];
      },
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        assert.deepEqual(where, { id: warehouseId, merchant_id: request.merchant_id });
        return { ...request.pickup, province_code: '01', district_code: null, ward_code: '00001' };
      },
    },
  };
  const gate = () =>
    recipientAddress(
      async (_tx, q) =>
        buildResolution(
          q,
          { version: 'fixture', effectiveFrom: new Date(0), effectiveTo: null, source: 'fixture' },
          [
            { level: 'PROVINCE', canonicalCode: '01', carrierIdentifier: 'Hà Nội' },
            { level: 'WARD', canonicalCode: '00001', carrierIdentifier: 'Phường Ba Đình' },
            { level: 'PROVINCE', canonicalCode: '48', carrierIdentifier: 'Đà Nẵng' },
            { level: 'WARD', canonicalCode: '20194', carrierIdentifier: 'Phường Hải Châu' },
          ]
        ),
      tx as never,
      command,
      'GHTK',
      new Date()
    );
  const mapped = await gate();
  assert.ok(mapped.mapped);
  const booked = await createRequest(
    tx as never,
    command,
    account,
    mapped.ids,
    undefined,
    mapped.pickup
  );
  const f = fixture(async () =>
    Response.json({ success: true, order: { label: request.tracking_code } })
  );
  assert.equal((await f.client.create(booked)).kind, 'SUCCEEDED');
  const { order } = JSON.parse(String(f.calls[0].init.body));
  assert.equal(order.pick_province, 'Hà Nội');
  assert.equal(order.pick_ward, 'Phường Ba Đình');
  assert.equal(order.province, 'Đà Nẵng');
  assert.equal(order.ward, 'Phường Hải Châu');
  assert.equal(Object.hasOwn(order, 'pick_district'), false);
  assert.equal(Object.hasOwn(order, 'district'), false);
  resolves = false;
  assert.deepEqual(await gate(), {
    mapped: false,
    reason: 'NOT_CONFIRMED',
    level: null,
    pickupSide: true,
  });
  assert.equal(f.calls.length, 1);
});

test('duplicate orders require an existing valid label, including on HTTP conflict', async () => {
  for (const [label, expected] of [
    [request.tracking_code, 'SUCCEEDED'],
    [undefined, 'OUTCOME_UNKNOWN'],
    ['bad/label', 'OUTCOME_UNKNOWN'],
    [token, 'OUTCOME_UNKNOWN'],
  ] as const) {
    const f = fixture(async () =>
      Response.json(
        {
          success: false,
          error: {
            code: 'ORDER_ID_EXIST',
            partner_id: request.client_reference,
            ghtk_label: label,
          },
        },
        { status: 409 }
      )
    );
    const result = await f.client.create(request);
    assert.equal(result.kind, expected);
    assert.ok(!JSON.stringify(result).includes(token));
  }
});

test('free-text refusals reconcile; only an allowlisted code or a 200 success is final', async () => {
  // FEAT-CAR-10 D7/D9 applied to GHTK: a message can carry a timeout, so it never releases a booking.
  const f = fixture(async () =>
    Response.json(
      { success: false, message: 'Đơn đã lấy hàng, không thể hủy đơn' },
      { status: 400 }
    )
  );
  assert.deepEqual(normalizeCancel(await f.client.cancel(request, signal)), {
    kind: 'OUTCOME_UNKNOWN',
  });
  assert.equal(f.calls[0].path, '/services/shipment/cancel/' + request.tracking_code);
  assert.equal(f.calls[0].init.method, 'POST');
  assert.equal(f.opened[0].mutation, true);
  const invalid = fixture(async () =>
    Response.json({ success: false, message: 'Invalid recipient address' })
  );
  assert.deepEqual(await invalid.client.create(request), { kind: 'OUTCOME_UNKNOWN' });
  const ok = fixture(async () => Response.json({ success: true }));
  assert.equal((await ok.client.cancel(request, signal)).kind, 'SUCCEEDED');
  const created = fixture(async () => Response.json({ success: true }, { status: 201 }));
  assert.equal((await created.client.cancel(request, signal)).kind, 'OUTCOME_UNKNOWN');
  const truthy = fixture(async () => Response.json({ success: 'true' }));
  assert.equal((await truthy.client.cancel(request, signal)).kind, 'OUTCOME_UNKNOWN');
});

test('an echoed partner reference that is not ours is unknown', async () => {
  for (const partner_id of ['OTHER', '', null, 42]) {
    const f = fixture(async () =>
      Response.json({ success: true, order: { partner_id, label: request.tracking_code } })
    );
    assert.deepEqual(await f.client.create(request), { kind: 'OUTCOME_UNKNOWN' });
  }
  const absent = fixture(async () =>
    Response.json({ success: true, order: { label: request.tracking_code } })
  );
  assert.equal((await absent.client.create(request)).kind, 'SUCCEEDED');
});

test('a lookup the account can never make is UNSUPPORTED, not a wait', async () => {
  const f = fixture(async () => assert.fail('no request may be sent'));
  const other = { ...request, environment: 'production' };
  assert.deepEqual(await f.client.lookupCreate(other), { kind: 'UNSUPPORTED' });
  assert.deepEqual(await f.client.lookupCancel(other, signal), { kind: 'UNSUPPORTED' });
  assert.deepEqual(f.calls, []);
});

test('only matching status evidence reconciles a pending command', async () => {
  for (const [status, expected] of [
    [-1, 'CANCELLED'],
    ['12', 'ACTIVE'],
    [3, 'ACTIVE'],
    [999, 'UNKNOWN'],
    [{}, 'UNKNOWN'],
  ] as const) {
    const f = fixture(async () =>
      Response.json({
        success: true,
        order: { status, label_id: request.tracking_code, partner_id: request.client_reference },
      })
    );
    assert.equal((await f.client.lookupCancel(request, signal)).kind, expected);
    assert.deepEqual(await f.client.lookupCreate(request), {
      kind: 'FOUND',
      waybill_code: request.tracking_code,
    });
    assert.deepEqual(
      f.calls.map((call) => call.path),
      [
        '/services/shipment/v2/' + request.tracking_code,
        '/services/shipment/v2/partner_id:' + request.client_reference,
      ]
    );
    assert.ok(f.calls.every((call) => call.init.method === 'GET'));
    assert.equal(f.opened[1].capability, 'LOOKUP_BY_CLIENT_REF');
  }
  const other = fixture(async () =>
    Response.json({ success: true, order: { status: -1, label_id: 'OTHER', partner_id: 'OTHER' } })
  );
  assert.deepEqual(await other.client.lookupCancel(request, signal), { kind: 'UNKNOWN' });
  assert.deepEqual(await other.client.lookupCreate(request), { kind: 'UNKNOWN' });
});

test('5xx, timeout, malformed and transient carrier responses preserve uncertainty and redact tokens', async () => {
  const replies: Send[] = [
    async () => Response.json({ success: false, message: 'invalid' }, { status: 503 }),
    async () => Response.json({ success: false, message: 'timeout' }),
    async () => Response.json({ success: false, message: 'Unknown error' }),
    async () => Response.json({ success: false, error: { code: 'NEW_PROVIDER_CODE' } }),
    async () => new Response('invalid JSON'),
    async () => {
      throw new Error(token);
    },
    async (_url, init) =>
      new Promise((_resolve, reject) =>
        init.signal!.addEventListener('abort', () => reject(new Error(token)), { once: true })
      ),
  ];
  for (const reply of replies) {
    const { client } = fixture(reply);
    assert.deepEqual(await client.create(request), { kind: 'OUTCOME_UNKNOWN' });
    assert.deepEqual(await client.cancel(request, signal), { kind: 'OUTCOME_UNKNOWN' });
    assert.deepEqual(await client.lookupCancel(request, signal), { kind: 'UNKNOWN' });
  }
});

test('binary PDF is tied to the requested label and bounded by both declared and streamed length', async () => {
  const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0xff, 0x00]);
  const f = fixture(async () => new Response(bytes));
  const document = normalizeCarrierLabel(
    await f.client.label(request, signal),
    request.tracking_code
  );
  assert.deepEqual(document, {
    format: 'PDF',
    content_base64: bytes.toString('base64'),
    byte_length: bytes.length,
  });
  assert.equal(f.calls[0].path, '/services/label/' + request.tracking_code);
  assert.equal(f.calls[0].init.method, 'GET');
  for (const response of [
    new Response('html'),
    new Response(bytes, { headers: { 'content-length': String(MAX_LABEL_BYTES + 1) } }),
    new Response(Buffer.concat([bytes, Buffer.alloc(MAX_LABEL_BYTES)])),
    new Response(bytes, { status: 502 }),
  ]) {
    assert.equal(
      (await fixture(async () => response).client.label(request, signal)).kind,
      'OUTCOME_UNKNOWN'
    );
  }
});

test('authenticated checks only the token and preserves state on an outage', async () => {
  const input = { token, environment: 'sandbox' };
  for (const [status, body, next] of [
    [200, '{"success":true}', 'ACTIVE'],
    [403, '', 'INVALID'],
    [503, '', null],
    [200, '{}', null],
    [200, '', null],
  ] as const) {
    const f = fixture(async () => new Response(body, { status }));
    const result = classify(await f.client.probe(input, signal), '');
    assert.equal(result.next, next);
    assert.deepEqual(result.capabilities, next === 'ACTIVE' ? ['AUTHENTICATE'] : []);
    assert.equal(f.calls[0].path, '/services/authenticated');
    assert.equal(f.calls[0].init.method, 'GET');
  }
});

test('missing partner code refuses locally and config pins the credential destination', async () => {
  const f = fixture(async () => assert.fail('unexpected request'), '');
  assert.match(f.client.configurationError!, /GHTK_CLIENT_SOURCE/);
  assert.equal(f.client.canProbe('sandbox'), false);
  assert.deepEqual(await f.client.create(request), {
    kind: 'NOT_SENT',
    failure_code: 'CARRIER_UNAVAILABLE',
    reason: f.client.configurationError,
  });
  assert.equal(
    (await f.client.probe({ token, environment: 'sandbox' }, signal)).kind,
    'UNAVAILABLE'
  );
  assert.deepEqual(f.opened, []);
  assert.deepEqual(f.calls, []);
  const env = {
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://localhost/unused',
    S3_ACCESS_KEY: 'unused',
    S3_SECRET_KEY: 'unused',
  };
  assert.equal(validateConfig(env).GHTK_API_BASE_URL, GHTK_STAGING);
  assert.equal(
    validateConfig({ ...env, GHTK_API_BASE_URL: GHTK_PRODUCTION }).GHTK_API_BASE_URL,
    GHTK_PRODUCTION
  );
  assert.throws(
    () => validateConfig({ ...env, GHTK_API_BASE_URL: 'https://example.invalid' }),
    /GHTK_API_BASE_URL/
  );
});

test('GHTK uses its tenant account’s current encrypted token and enforces ACTION for mutations', async () => {
  const vault = new CarrierVault(randomBytes(32));
  const address = {
    merchant_id: request.merchant_id,
    account_id: request.carrier_account_id,
    version_id: randomUUID(),
  };
  const ciphertext = vault.seal(address, token);
  const tx = {
    carrierAccount: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        assert.deepEqual(where, {
          merchant_id: request.merchant_id,
          id: request.carrier_account_id,
          carrier_code: 'GHTK',
          environment: 'sandbox',
          status: 'ACTIVE',
          permission_profile: 'ACTION',
        });
        return { external_account_ref: null, encrypted_credentials: address.version_id };
      },
    },
    carrierCredentialVersion: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        assert.equal(where.account_id, address.account_id);
        assert.equal(where.merchant_id, address.merchant_id);
        assert.equal(where.id, address.version_id);
        assert.equal(where.status, 'CURRENT');
        return { id: address.version_id, ciphertext };
      },
    },
  };
  const open = accountCredentials(
    { $transaction: (work: (transaction: typeof tx) => unknown) => work(tx) } as never,
    vault,
    { check: async () => ({ allowed: false, outcome: 'UNSUPPORTED' }) },
    'GHTK'
  );
  assert.deepEqual(await open(request, true), { shopId: '', token });
  assert.equal(await open({ ...request, carrier_code: 'GHN' }, true), null);
});

test('review 2f46: a bare 401/403 after a create or cancel was sent reconciles, never settles', async () => {
  for (const status of [401, 403]) {
    const f = fixture(async () => new Response(null, { status }));
    assert.deepEqual(await f.client.create(request), { kind: 'OUTCOME_UNKNOWN' });
    assert.deepEqual(normalizeCancel(await f.client.cancel(request, signal)), {
      kind: 'OUTCOME_UNKNOWN',
    });
    assert.equal(f.calls.length, 2);
    // Nothing was sent by a probe yet: a refused token there is still an auth rejection.
    assert.equal(
      (await f.client.probe({ token, environment: 'sandbox' }, signal)).kind,
      'REJECTED'
    );
  }
});

test('review 2f46: a duplicate is ours only when every partner echo is our reference', async () => {
  const label = request.tracking_code;
  const ref = request.client_reference;
  for (const [envelope, expected] of [
    [{ error: { code: 'ORDER_ID_EXIST', partner_id: ref, ghtk_label: label } }, 'SUCCEEDED'],
    [{ error: { code: 'ORDER_ID_EXIST', ghtk_label: label } }, 'OUTCOME_UNKNOWN'],
    [
      {
        error: { code: 'ORDER_ID_EXIST', partner_id: ref, ghtk_label: label },
        order: { partner_id: 'SD2' },
      },
      'OUTCOME_UNKNOWN',
    ],
    [
      { error: { code: 'ORDER_ID_EXIST', ghtk_label: label }, order: { partner_id: ref } },
      'SUCCEEDED',
    ],
    [
      { error: { code: 'ORDER_ID_EXIST', partner_id: ref, ghtk_label: label }, partner_id: 'SD2' },
      'OUTCOME_UNKNOWN',
    ],
    [{ error: { code: 'ORDER_ID_EXIST', partner_id: ref } }, 'OUTCOME_UNKNOWN'],
  ] as const) {
    const f = fixture(async () => Response.json({ success: false, ...envelope }, { status: 409 }));
    assert.equal((await f.client.create(request)).kind, expected, JSON.stringify(envelope));
  }
});

test('review 2f46: the cancel waybill read goes through TRACKING_POLL; denied means UNSUPPORTED', async () => {
  const calls: string[] = [];
  const checked: (string | undefined)[] = [];
  const client = (allowed: 'yes' | 'no' | 'later') =>
    new GhtkClient(
      undefined,
      partner,
      async (_target, _mutation, capability) => {
        checked.push(capability);
        if (capability === 'TRACKING_POLL' && allowed !== 'yes')
          return {
            kind: 'NOT_SENT',
            failure_code: allowed === 'no' ? 'CARRIER_UNSUPPORTED' : 'CARRIER_UNAVAILABLE',
          };
        return { token, shopId: '' };
      },
      async (url) => {
        calls.push(new URL(url).pathname);
        return Response.json({
          success: true,
          order: { status: -1, label_id: request.tracking_code },
        });
      },
      30
    );
  assert.deepEqual(await client('no').lookupCancel(request, signal), { kind: 'UNSUPPORTED' });
  assert.deepEqual(await client('later').lookupCancel(request, signal), { kind: 'UNKNOWN' });
  assert.deepEqual(calls, []);
  assert.deepEqual(await client('yes').lookupCancel(request, signal), { kind: 'CANCELLED' });
  assert.deepEqual(checked, ['TRACKING_POLL', 'TRACKING_POLL', 'TRACKING_POLL']);
  assert.equal(calls.length, 1);
});

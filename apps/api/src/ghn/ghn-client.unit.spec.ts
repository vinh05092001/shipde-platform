import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { GHN_STAGING, GHN_PRODUCTION, validateConfig } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { everyCodeMapped } from '../carrier-address-mapping/carrier-address-gate.unit-support';
import { accountOutcome } from '../carrier-switch/carrier-switch-plan';
import { normalizeCarrierLabel } from '../labels/label-carrier-gateway';
import { normalizeCreate, normalizeLookup } from '../shipment-create/carrier-create-gateway';
import { createRefusal } from '../shipment-create/shipment-create-account';
import { ShipmentCreateService } from '../shipment-create/shipment-create.service';
import { SHIPMENT_DRAFT_PERMISSION } from '../shipment-drafts/shipment-draft-access';
import { createResult, reconcileStep } from '../shipment-create/shipment-create-policy';
import { backgroundAction } from '../shipment-create/shipment-create-reconciler';
import { normalizeUpdate, normalizeUpdateLookup } from '../shipment-update/carrier-update-gateway';
import { reconcileStep as updateStep } from '../shipment-update/shipment-update-reconcile';
import { accountCredentials, type OpenCredentials } from './ghn-credentials';
import { GhnClient } from './ghn-client';
import {
  GhnCreateGateway,
  GhnCancelGateway,
  GhnUpdateGateway,
  GhnLabelGateway,
} from './ghn-gateways';

const token = randomUUID(),
  shopId = '12',
  code = 'GHN123';
const signal = new AbortController().signal;
const r = {
  merchant_id: randomUUID(),
  carrier_account_id: randomUUID(),
  carrier_code: 'GHN',
  environment: 'sandbox',
  client_reference: 'SD101',
  tracking_code: code,
  waybill_code: code,
  weight_gram: 500,
  length_cm: 10,
  height_cm: 8,
  width_cm: 6,
  fee_payer: 'SHOP' as const,
  cod_vnd: 20000,
  declared_value_vnd: 30000,
  note: 'Ring',
  changed_fields: ['note'],
  recipient: {
    recipient_name: 'Test',
    recipient_address: 'Test street',
    recipient_phone: '000',
    recipient_ward: 'Ward',
    recipient_province: 'Province',
    items: [{ name: 'Parcel', quantity: 1 }],
  },
  recipient_address: { mapping_version: 'v1', province: '1', district: '2', ward: '003' },
};
const shops = { shops: [{ _id: shopId, district_id: 10 }] };
const services = [{ service_id: 22, service_type_id: 2 }];
const ok = (data: unknown) => Response.json({ code: 200, data });
type Fetch = (url: string, init: RequestInit) => Promise<Response>;
function fixture(
  reply: Fetch,
  timeout = 500,
  open: OpenCredentials = async () => ({ token, shopId }),
  origin = GHN_STAGING
) {
  const calls: { path: string; init: RequestInit; body: Record<string, unknown> | undefined }[] =
    [];
  const client = new GhnClient(
    origin,
    open,
    async (url, init) => {
      assert.equal(new URL(url).origin, origin);
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ path: new URL(url).pathname, init, body });
      return reply(url, init);
    },
    timeout
  );
  return {
    client,
    calls,
    create: new GhnCreateGateway(client),
    cancel: new GhnCancelGateway(client),
    label: new GhnLabelGateway(client),
    update: new GhnUpdateGateway(client),
  };
}

test('create discovers the route, preserves the reference and maps units, recipient and service', async () => {
  const f = fixture(async (url) =>
    url.includes('/shop/all')
      ? ok(shops)
      : url.endsWith('/available-services')
        ? ok(services)
        : ok({ order_code: code })
  );
  assert.deepEqual(await f.create.create(r), { kind: 'SUCCEEDED', waybill_code: code });
  assert.deepEqual(
    f.calls.map((c) => c.path),
    ['shop/all', 'shipping-order/available-services', 'shipping-order/create'].map(
      (path) => '/shiip/public-api/v2/' + path
    )
  );
  assert.deepEqual(f.calls[1].body, { shop_id: 12, from_district: 10, to_district: 2 });
  assert.deepEqual(f.calls[2].body, {
    client_order_code: 'SD101',
    to_name: 'Test',
    to_phone: '000',
    to_address: 'Test street',
    to_district_id: 2,
    to_ward_code: '003',
    items: r.recipient.items,
    weight: 500,
    length: 10,
    width: 6,
    height: 8,
    insurance_value: 30000,
    cod_amount: 20000,
    payment_type_id: 1,
    note: 'Ring',
    service_id: 22,
    required_note: 'KHONGCHOXEMHANG',
  });
  assert.equal(f.calls[0].init.method, 'GET');
  assert.equal(new Headers(f.calls[0].init.headers).has('ShopId'), false);
  assert.equal(new Headers(f.calls[2].init.headers).get('ShopId'), shopId);
  assert.ok(
    f.calls.every(
      (c) => new Headers(c.init.headers).get('Token') === token && c.init.redirect === 'error'
    )
  );
  const blocked = fixture(async (url) => (url.includes('/shop/all') ? ok(shops) : ok([])));
  assert.equal((await blocked.create.create(r)).kind, 'NOT_SENT');
  assert.equal(blocked.calls.length, 2);
});

test('lookup requires the requested client reference or explicit absence', async () => {
  const find = (reply: Response) =>
    fixture(async (url) => {
      assert.equal(new URL(url).searchParams.get('client_order_code'), r.client_reference);
      assert.ok(url.includes('/detail-by-client-code?'));
      return reply;
    }).create.lookup(r);
  assert.deepEqual(await find(ok({ order_code: code, client_order_code: r.client_reference })), {
    kind: 'FOUND',
    waybill_code: code,
  });
  assert.equal(
    (await find(ok({ order_code: code, client_order_code: 'SD-other' }))).kind,
    'UNKNOWN'
  );
  assert.equal(
    (await find(Response.json({ code: 400, code_message: 'ORDER_NOT_FOUND' }))).kind,
    'NOT_FOUND'
  );
  assert.equal((await find(new Response(null, { status: 404 }))).kind, 'UNKNOWN');
});

test('cancel matches the per-order result, update sends only the requested patch, detail reconciles both', async () => {
  const f = fixture(async (url) =>
    url.endsWith('/cancel')
      ? ok([{ order_code: code, result: true }])
      : url.endsWith('/update')
        ? ok(null)
        : ok({ order_code: code, status: 'cancel', weight: 500, payment_type_id: 2 })
  );
  assert.deepEqual(await f.cancel.cancel(r, signal), { kind: 'SUCCEEDED' });
  assert.deepEqual(f.calls[0].body, { order_codes: [code] });
  assert.deepEqual(await f.cancel.lookup(r, signal), { kind: 'CANCELLED' });
  assert.deepEqual(await f.update.update(r), { kind: 'SUCCEEDED', fee_vnd: null });
  assert.deepEqual(f.calls[2].body, { order_code: code, note: 'Ring' });
  assert.deepEqual(await f.update.lookup(r), {
    kind: 'FOUND',
    content: { weight_gram: 500, fee_payer: 'RECIPIENT' },
    fee_vnd: null,
  });
  assert.deepEqual(
    f.calls.map((c) => [c.path.split('/').at(-1), c.init.method]),
    [
      ['cancel', 'POST'],
      ['detail', 'GET'],
      ['update', 'POST'],
      ['detail', 'GET'],
    ]
  );
  const other = fixture(async () => ok([{ order_code: 'other', result: true }]));
  assert.equal((await other.cancel.cancel(r, signal)).kind, 'OUTCOME_UNKNOWN');
  assert.equal(
    (await other.update.update({ ...r, changed_fields: ['note', 'cod_vnd'] })).kind,
    'NOT_SENT'
  );
  assert.equal(other.calls.length, 1);
});

test('label exchanges the short-lived token on the same origin without account headers', async () => {
  const pdf = '%PDF-1.7\nfixture';
  const f = fixture(async (url) =>
    url.endsWith('gen-token')
      ? ok({ token: 'print/value' })
      : new Response(pdf, { headers: { 'content-type': 'application/pdf' } })
  );
  const result = normalizeCarrierLabel(await f.label.getLabel(r, signal), code);
  assert.equal(result?.content_base64, Buffer.from(pdf).toString('base64'));
  assert.deepEqual(
    f.calls.map((c) => c.path),
    ['/shiip/public-api/v2/a5/gen-token', '/a5/public-api/printA5']
  );
  assert.deepEqual(f.calls[0].body, { order_codes: [code] });
  assert.equal(f.calls[1].init.headers, undefined);
});

type Fixture = ReturnType<typeof fixture>;
const operations = [
  ['create', (f: Fixture) => f.create.create(r)],
  ['cancel', (f: Fixture) => f.cancel.cancel(r, signal)],
  ['label', (f: Fixture) => f.label.getLabel(r, signal)],
  ['print', (f: Fixture) => f.label.getLabel(r, signal)],
  ['service', (f: Fixture) => f.create.create(r)],
  ['update', (f: Fixture) => f.update.update(r)],
  ['detail', (f: Fixture) => f.cancel.lookup(r, signal)],
  ['reference', (f: Fixture) => f.create.lookup(r)],
  [
    'shop',
    (f: Fixture) =>
      f.client.probe({ environment: 'sandbox', token, shopId }, AbortSignal.timeout(20)),
  ],
] as const;
for (const [operation, run] of operations) {
  test(
    operation + ' classifies explicit, transient and timeout responses without echoing credentials',
    async () => {
      const lookup = operation === 'detail' || operation === 'reference';
      const shop = operation === 'shop';
      const cases: [Fetch, string][] = [
        [
          async () =>
            Response.json({ code: 400, message: token, code_message: 'VALIDATION_ERROR' }),
          shop
            ? 'INVALID_RESPONSE'
            : lookup
              ? 'UNKNOWN'
              : operation === 'print'
                ? 'OUTCOME_UNKNOWN'
                : 'REJECTED',
        ],
        [
          async () => Response.json({ code: 400, message: token }, { status: 503 }),
          shop ? 'UNAVAILABLE' : lookup ? 'UNKNOWN' : 'OUTCOME_UNKNOWN',
        ],
        [
          async (_url, init) =>
            new Promise((_resolve, reject) =>
              init.signal!.addEventListener('abort', () => reject(new Error(token)), { once: true })
            ),
          shop ? 'TIMEOUT' : lookup ? 'UNKNOWN' : 'OUTCOME_UNKNOWN',
        ],
      ];
      for (const [reply, expected] of cases) {
        const f = fixture(async (url, init) => {
          if ((operation === 'create' || operation === 'service') && url.includes('/shop/all'))
            return ok(shops);
          if (operation === 'print' && url.endsWith('/gen-token'))
            return ok({ token: 'print/value' });
          if (operation === 'create' && url.endsWith('/available-services')) return ok(services);
          return reply(url, init);
        }, 20);
        const result = await run(f);
        assert.equal(result.kind, expected);
        assert.ok(!JSON.stringify(result).includes(token));
      }
    }
  );
}

test('shop discovery and credential access bind environment, merchant, shop and current vault version', async () => {
  const f = fixture(async () => ok(shops));
  assert.deepEqual(await f.client.probe({ token, shopId, environment: 'sandbox' }, signal), {
    kind: 'AUTHENTICATED',
    shops: [shopId],
    pickupDistrict: 10,
  });
  assert.equal((await f.create.create({ ...r, environment: 'production' })).kind, 'NOT_SENT');
  assert.equal((await f.cancel.cancel({ ...r, carrier_code: 'JT' }, signal)).kind, 'NOT_SENT');
  assert.equal(f.calls.length, 1);
  const vault = new CarrierVault(Buffer.alloc(32, 7));
  const address = {
    merchant_id: r.merchant_id,
    account_id: r.carrier_account_id,
    version_id: randomUUID(),
  };
  const ciphertext = vault.seal(address, token);
  const tx = {
    carrierAccount: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        assert.deepEqual(where, {
          merchant_id: r.merchant_id,
          id: r.carrier_account_id,
          environment: 'sandbox',
          carrier_code: 'GHN',
          status: 'ACTIVE',
          permission_profile: 'ACTION',
        });
        return { external_account_ref: shopId, encrypted_credentials: address.version_id };
      },
    },
    carrierCredentialVersion: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        assert.equal(where.merchant_id, address.merchant_id);
        assert.equal(where.account_id, address.account_id);
        assert.equal(where.id, address.version_id);
        assert.equal(where.status, 'CURRENT');
        return { id: address.version_id, ciphertext };
      },
    },
  };
  const open = accountCredentials(
    { $transaction: (work: (t: typeof tx) => unknown) => work(tx) } as never,
    vault,
    { check: async () => ({ allowed: false, outcome: 'UNSUPPORTED' }) }
  );
  assert.deepEqual(await open(r, true), { shopId, token });
  assert.deepEqual(await open(r, true, 'SERVICEABILITY'), {
    kind: 'NOT_SENT',
    failure_code: 'CARRIER_UNSUPPORTED',
  });
});

test('config defaults to staging and rejects destinations that could receive another environment’s secrets', () => {
  const env = {
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://localhost/unused',
    S3_ACCESS_KEY: 'unused',
    S3_SECRET_KEY: 'unused',
  };
  assert.equal(validateConfig(env).GHN_API_BASE_URL, GHN_STAGING);
  assert.equal(
    validateConfig({ ...env, GHN_API_BASE_URL: GHN_PRODUCTION }).GHN_API_BASE_URL,
    GHN_PRODUCTION
  );
  assert.throws(
    () => validateConfig({ ...env, GHN_API_BASE_URL: 'https://example.org' }),
    /GHN_API_BASE_URL/
  );
});

const routed = (create: () => Response) =>
  fixture(async (url) =>
    url.includes('/shop/all')
      ? ok(shops)
      : url.endsWith('/available-services')
        ? ok(services)
        : create()
  );

test('D7: create reaches CREATE_FAILED only on a listed GHN rejection, never on a timeout in message', async () => {
  const status = async (reply: () => Response) =>
    createResult(normalizeCreate(await routed(reply).create.create(r))).status;
  // The reviewer's reply: HTTP 400, code 400, the timeout only in `message`.
  const timeout = () =>
    Response.json({ code: 400, message: 'Timeout khi tạo đơn', data: null }, { status: 400 });
  assert.equal(await status(timeout), 'CREATE_OUTCOME_UNKNOWN');
  for (const code_message of ['USER_ERR_COMMON', 'PROCESSING', 'SOMETHING_NEW', 42]) {
    const reply = () =>
      Response.json({ code: 400, message: 'Đang xử lý', code_message }, { status: 400 });
    assert.equal(await status(reply), 'CREATE_OUTCOME_UNKNOWN');
  }
  for (const code of [500, 502, 504]) {
    const reply = () => Response.json({ code, message: 'error' }, { status: code });
    assert.equal(await status(reply), 'CREATE_OUTCOME_UNKNOWN');
  }
  const listed = () =>
    Response.json(
      { code: 400, code_message: 'VALIDATION_ERROR', message: 'timeout' },
      { status: 400 }
    );
  assert.equal(await status(listed), 'CREATE_FAILED');
});

test('D8: create never accepts a waybill whose echoed reference is another order', async () => {
  const run = (data: Record<string, unknown>) => routed(() => ok(data)).create.create(r);
  assert.equal(
    (await run({ order_code: code, client_order_code: 'SD-other' })).kind,
    'OUTCOME_UNKNOWN'
  );
  assert.equal((await run({ order_code: code, client_order_code: 7 })).kind, 'OUTCOME_UNKNOWN');
  assert.deepEqual(await run({ order_code: code, client_order_code: r.client_reference }), {
    kind: 'SUCCEEDED',
    waybill_code: code,
  });
  // No echo: GHN's documented create reply; the waybill answers this request.
  assert.deepEqual(await run({ order_code: code }), { kind: 'SUCCEEDED', waybill_code: code });
});

test('D9: update succeeds only on a well-formed acknowledgement for this waybill', async () => {
  const run = async (data: unknown) =>
    normalizeUpdate(await fixture(async () => ok(data)).update.update(r)).kind;
  assert.equal(await run([{ order_code: code, result: 'false' }]), 'OUTCOME_UNKNOWN');
  assert.equal(await run({ order_code: code, result: 'false' }), 'OUTCOME_UNKNOWN');
  assert.equal(await run({ order_code: code, result: 'true' }), 'OUTCOME_UNKNOWN');
  assert.equal(await run({ order_code: code }), 'OUTCOME_UNKNOWN');
  assert.equal(await run({ order_code: 'other', result: true }), 'OUTCOME_UNKNOWN');
  assert.equal(await run(true), 'OUTCOME_UNKNOWN');
  assert.equal(await run([]), 'OUTCOME_UNKNOWN');
  assert.equal(await run({ order_code: code, result: false }), 'REJECTED');
  assert.equal(await run({ order_code: code, result: true }), 'SUCCEEDED');
  assert.equal(await run(null), 'SUCCEEDED');
});

test('D10: a client-reference lookup the account can never make goes to a person, not WAIT', async () => {
  const opened: (string | undefined)[] = [];
  const f = fixture(
    async () => assert.fail('no carrier call'),
    500,
    async (_target, _mutation, capability) => {
      opened.push(capability);
      return { kind: 'NOT_SENT', failure_code: 'CARRIER_UNSUPPORTED' };
    }
  );
  const lookup = normalizeLookup(await f.create.lookup(r));
  assert.deepEqual(lookup, { kind: 'UNSUPPORTED' });
  assert.deepEqual(opened, ['LOOKUP_BY_CLIENT_REF']);
  assert.equal(f.calls.length, 0);
  const now = Date.now();
  const step = reconcileStep(lookup, 1, new Date(now - 7 * 24 * 3600_000), now);
  assert.deepEqual(step, { step: 'MANUAL' });
  assert.equal(backgroundAction(step), 'MANUAL');
  // A capability that is only temporarily unavailable still waits for the next tick.
  const busy = fixture(
    async () => assert.fail('no carrier call'),
    500,
    async () => ({
      kind: 'NOT_SENT',
      failure_code: 'CARRIER_UNAVAILABLE',
    })
  );
  assert.deepEqual(normalizeLookup(await busy.create.lookup(r)), { kind: 'UNKNOWN' });
});

test('D12: a present malformed reference echo leaves the create unresolved', async () => {
  for (const client_order_code of [null, '', false, 0, {}, []]) {
    const f = routed(() => ok({ order_code: code, client_order_code }));
    assert.deepEqual(createResult(normalizeCreate(await f.create.create(r))), {
      status: 'CREATE_OUTCOME_UNKNOWN',
      waybill_code: null,
      failure_code: null,
    });
  }
});

const sandboxAccount = {
  id: r.carrier_account_id,
  carrier_code: 'GHN',
  environment: 'sandbox',
  status: 'ACTIVE',
  permission_profile: 'ACTION',
  warehouse_id: null,
};
const createAllowed = { check: async () => ({ allowed: true }) };

test('D13: a production connector refuses a sandbox account before claiming a valid draft', async () => {
  const f = fixture(async () => ok({ order_code: code }), 500, undefined, GHN_PRODUCTION);
  const actor = { role: 'OWNER', userId: randomUUID(), merchantId: r.merchant_id };
  const draft = {
    id: randomUUID(),
    version: 1,
    status: 'DRAFT',
    order: {
      branch_id: null,
      warehouse_id: 'W1',
      recipient_province_code: '1',
      recipient_district_code: '2',
      recipient_ward_code: '003',
    },
  };
  const tx = {
    user: { findFirst: async () => actor },
    warehouse: { findMany: async () => [{ id: randomUUID(), code: 'W1' }] },
    shipmentDraft: {
      findFirst: async () => draft,
      updateMany: async () => assert.fail('sandbox draft claimed by production connector'),
    },
    shipmentCreateCommand: {
      findFirst: async () => null,
      create: async () => assert.fail('create command written for mismatched account'),
    },
    carrierAccount: { findFirst: async () => sandboxAccount },
  };
  const db = { extended: { $transaction: (work: (tx: unknown) => unknown) => work(tx) } };
  const rbac = {
    lockAndAuthorizeActor: async () => ({
      actorSnapshot: actor,
      permSet: new Set([SHIPMENT_DRAFT_PERMISSION]),
    }),
  };
  const svc = new ShipmentCreateService(
    db as never,
    rbac as never,
    createAllowed as never,
    f.create,
    everyCodeMapped
  );
  await assert.rejects(
    svc.create(
      actor,
      draft.id,
      { version: 1, carrier_account_id: sandboxAccount.id },
      randomUUID(),
      'cid'
    ),
    (error) => {
      assert.ok(error instanceof CanonicalApiException);
      assert.equal(error.getStatus(), 422);
      assert.equal(error.code, 'CARRIER_UNSUPPORTED');
      assert.equal(error.next_action, 'CHOOSE_ANOTHER_ACCOUNT');
      const response = error.getResponse() as { error: { message: string } };
      assert.match(response.error.message, /môi trường/i);
      return true;
    }
  );
  assert.equal(draft.status, 'DRAFT');
  assert.equal(f.calls.length, 0);
});

test('D13: carrier-switch readiness requires a GHN account in the connector environment', async () => {
  const f = fixture(async () => ok({}), 500, undefined, GHN_PRODUCTION);
  const outcome = async (environment: string) =>
    accountOutcome(
      true,
      await createRefusal({} as never, createAllowed as never, f.create, r.merchant_id, {
        ...sandboxAccount,
        environment,
      })
    );
  assert.equal(await outcome('production'), 'READY');
  assert.equal(await outcome('sandbox'), 'ACCOUNT_NOT_USABLE');
  assert.equal(f.calls.length, 0);
});

test('D14: sandbox create and update lookups go to manual settlement after switching to production', async () => {
  const f = fixture(async () => ok({}), 500, undefined, GHN_PRODUCTION);
  const now = Date.now();
  const sent = new Date(now - 7 * 24 * 3600_000);
  const created = normalizeLookup(await f.create.lookup(r));
  assert.deepEqual(created, { kind: 'UNSUPPORTED' });
  assert.equal(backgroundAction(reconcileStep(created, 1, sent, now)), 'MANUAL');
  const updated = normalizeUpdateLookup(await f.update.lookup(r));
  assert.deepEqual(updated, { kind: 'UNSUPPORTED' });
  assert.deepEqual(updateStep(updated, ['note'], { ...r, note: null }, r, sent, now), {
    step: 'MANUAL',
  });
  assert.equal(f.calls.length, 0);

  const busy = fixture(async () => new Response(null, { status: 503 }));
  const temporary = normalizeUpdateLookup(await busy.update.lookup(r));
  assert.deepEqual(temporary, { kind: 'UNKNOWN' });
  assert.deepEqual(updateStep(temporary, ['note'], { ...r, note: null }, r, sent, now), {
    step: 'WAIT',
  });
});

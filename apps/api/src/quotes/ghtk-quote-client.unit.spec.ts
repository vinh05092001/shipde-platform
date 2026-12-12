import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import { APP_CONFIG } from '../config.token';
import { PrismaService } from '../prisma/prisma.service';
import { QuotesModule } from './quotes.module';
import { GHTK_STAGING } from '@shipde/config';
import { GhtkClient } from '../ghtk/ghtk-client';
import type { OpenCredentials } from '../ghn/ghn-credentials';
import {
  AdapterUnavailableError,
  CARRIER_QUOTE_CLIENT,
  type CarrierQuoteClient,
  InvalidCarrierQuoteResponseError,
  type QuoteAccount,
} from './carrier-quote-client';
import { dispatchCarrierQuotes } from './dispatch-carrier-quotes';
import { compareRouteQuotes } from './quote-handoff';
import { fanOutQuotes, type QuoteReceipt } from './quote-fanout';
import { GhtkQuoteClient } from './ghtk-quote-client';
import { type QuoteAddressIds, quoteAddresses } from './quote-address';
import { liveQuoteInput } from './quote-input';
import { buildResolution } from '../carrier-address-mapping/resolution';

const account: QuoteAccount = {
  id: 'quote-account',
  merchant_id: 'quote-merchant',
  carrier_code: 'GHTK',
  environment: 'sandbox',
};
const signal = new AbortController().signal;
const input = liveQuoteInput({
  origin: { province_code: '01', district_code: null, ward_code: '00001' },
  destination: {
    province_code: '48',
    district_code: null,
    ward_code: '20194',
    street_line: '12 Trần Phú',
  },
  parcel: { weight_gram: 1200, declared_value_vnd: 250000 },
  cod_amount_vnd: 180000,
});
const ids: QuoteAddressIds = {
  origin: { province: 'Hà Nội', district: null, ward: 'Phường Ba Đình', mapping_version: 'v1' },
  destination: {
    province: 'Đà Nẵng',
    district: null,
    ward: 'Phường Hải Châu',
    mapping_version: 'v1',
  },
};
const credential = 'fixture-token';
const source = 'fixture-partner';

test('fee uses the resolved names, skips two-tier districts and uses the account QUOTE credential', async () => {
  const answers = new Map();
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
      return { token: credential, shopId: '' };
    },
    async (url, init) => {
      const request = new URL(url);
      assert.equal(request.origin, GHTK_STAGING);
      assert.equal(request.pathname, '/services/shipment/fee');
      assert.equal(init.method, 'GET');
      assert.equal(init.redirect, 'error');
      assert.equal(init.body, undefined);
      assert.equal(new Headers(init.headers).get('Token'), credential);
      assert.equal(new Headers(init.headers).get('X-Client-Source'), source);
      for (const [key, value] of request.searchParams) answers.set(key, value);
      return Response.json({
        success: true,
        fee: { name: 'area1', delivery: true, fee: 20000, insurance_fee: 1000 },
      });
    }
  );
  const at = new Date();
  const resolved = await quoteAddresses(
    async (_tx, q) =>
      buildResolution(
        q,
        {
          version: 'v1',
          effectiveFrom: new Date(0),
          effectiveTo: null,
          source: 'fixture',
        },
        [
          { level: 'PROVINCE', canonicalCode: '01', carrierIdentifier: 'Hà Nội' },
          { level: 'WARD', canonicalCode: '00001', carrierIdentifier: 'Phường Ba Đình' },
          { level: 'PROVINCE', canonicalCode: '48', carrierIdentifier: 'Đà Nẵng' },
          { level: 'WARD', canonicalCode: '20194', carrierIdentifier: 'Phường Hải Châu' },
        ]
      ),
    {} as never,
    [account],
    input,
    at
  );
  const address = resolved.get('GHTK');
  assert.ok(address && 'ids' in address);
  const module = await Test.createTestingModule({ imports: [QuotesModule] })
    .overrideProvider(PrismaService)
    .useValue({})
    .overrideProvider(APP_CONFIG)
    .useValue({ CARRIER_MODE: 'live' })
    .overrideProvider(GhtkClient)
    .useValue(client)
    .compile();
  try {
    const dispatch = module.get<CarrierQuoteClient>(CARRIER_QUOTE_CLIENT);
    const receipts = new Map<string, QuoteReceipt>();
    const results = await fanOutQuotes(
      dispatch,
      [account],
      input,
      { budgetMs: 1000, accountTimeoutMs: 500 },
      Date.now(),
      resolved,
      receipts
    );
    const compared = compareRouteQuotes(results, Date.now(), receipts).options[0];
    assert.deepEqual(compared.fees, [
      { code: 'BASE_FREIGHT', amount_vnd: 20000 },
      { code: 'INSURANCE_FEE', amount_vnd: 1000 },
    ]);
    assert.equal(compared.service_code, 'GHTK_STANDARD');
    assert.equal(compared.total_fee_vnd, 21000);
    assert.equal(compared.expires_at, null);
    assert.equal(compared.handoff.pickup.status, 'UNVERIFIED');
    assert.equal(compared.handoff.delivery.status, 'CONFIRMED');
    assert.equal(compared.vat_included, null);
    assert.equal(results[0].options[0].normalized, undefined);
  } finally {
    await module.close();
  }
  assert.deepEqual(Object.fromEntries(answers), {
    pick_province: 'Hà Nội',
    pick_ward: 'Phường Ba Đình',
    province: 'Đà Nẵng',
    ward: 'Phường Hải Châu',
    address: '12 Trần Phú',
    weight: '1200',
    value: '250000',
  });
});

const open: OpenCredentials = async () => ({ token: credential, shopId: '' });
test('legacy or mixed mappings include only the district present on that side', async () => {
  for (const side of ['origin', 'destination'] as const) {
    const client = new GhtkClient(undefined, source, open, async (url) => {
      const query = new URL(url).searchParams;
      assert.equal(query.get('pick_district'), side === 'origin' ? 'Quận Cũ' : null);
      assert.equal(query.get('district'), side === 'destination' ? 'Quận Cũ' : null);
      return Response.json({ success: true, fee: { delivery: false } });
    });
    assert.deepEqual(
      await new GhtkQuoteClient(client).quote(account, input, signal, {
        ...ids,
        [side]: { ...ids[side], district: 'Quận Cũ' },
      }),
      { kind: 'UNSUPPORTED', reason_code: 'ROUTE_NOT_SERVED' }
    );
  }
});

test('explicit auth, failed envelopes and malformed or ambiguous prices are separate outcomes', async () => {
  const quote = (factory: () => Response) =>
    new GhtkQuoteClient(new GhtkClient(undefined, source, open, async () => factory())).quote(
      account,
      input,
      signal,
      ids
    );
  assert.deepEqual(await quote(() => new Response(null, { status: 401 })), {
    kind: 'ACCOUNT_ACTION_REQUIRED',
    reason_code: 'CARRIER_AUTH_REQUIRED',
  });
  const message = 'Khối lượng vượt giới hạn';
  assert.deepEqual(await quote(() => Response.json({ success: false, message })), {
    kind: 'UNKNOWN_ERROR',
    reason_code: 'PROVIDER_ERROR',
    refusal_message: message,
  });
  assert.deepEqual(
    await quote(() => Response.json({ success: true, fee: { delivery: false, reason: message } })),
    {
      kind: 'UNSUPPORTED',
      reason_code: 'ROUTE_NOT_SERVED',
      refusal_message: message,
    }
  );
  assert.deepEqual(await quote(() => Response.json({ message }, { status: 403 })), {
    kind: 'ACCOUNT_ACTION_REQUIRED',
    reason_code: 'CARRIER_AUTH_REQUIRED',
    refusal_message: message,
  });
  for (const bad of [
    { fee: '20000', insurance_fee: 0 },
    { fee: 20000 },
    { fee: 20000, insurance_fee: 0, extFees: [{ amount: 1 }] },
  ]) {
    await assert.rejects(
      quote(() => Response.json({ success: true, fee: { delivery: true, ...bad } })),
      InvalidCarrierQuoteResponseError
    );
  }
});

test('gated, mismatched, disabled, unmapped and pre-aborted reads never send', async () => {
  let opened = 0;
  const client = new GhtkClient(
    undefined,
    source,
    async () => {
      opened++;
      return { kind: 'NOT_SENT', failure_code: 'CARRIER_UNSUPPORTED' };
    },
    async () => assert.fail('must not send')
  );
  const live = dispatchCarrierQuotes('live', null, { ghtk: client });
  const off = dispatchCarrierQuotes('disabled', null, { ghtk: client });
  await assert.rejects(
    live.quote({ ...account, environment: 'production' }, input, signal, ids),
    AdapterUnavailableError
  );
  await assert.rejects(
    live.quote(account, input, signal, { ...ids, origin: { ...ids.origin, ward: '00001' } }),
    AdapterUnavailableError
  );
  await assert.rejects(off.quote(account, input, signal, ids), AdapterUnavailableError);
  await assert.rejects(live.quote(account, input, AbortSignal.abort(), ids));
  assert.equal(opened, 0);
  assert.deepEqual(await live.quote(account, input, signal, ids), {
    kind: 'ACCOUNT_ACTION_REQUIRED',
    reason_code: 'PARTNER_CONFIRMATION_REQUIRED',
  });
  assert.equal(opened, 1);
});

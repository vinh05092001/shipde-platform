import { handoffEvidence } from './quote-handoff';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { JT_SANDBOX } from '@shipde/config';
import { JtClient } from '../jt/jt-client';
import { readJtFeeTotal } from '../jt/jt-quote-fee';
import type { QuoteAccount } from './carrier-quote-client';
import { dispatchCarrierQuotes } from './dispatch-carrier-quotes';
import type { QuoteAddressIds } from './quote-address';
import { fanOutQuotes } from './quote-fanout';
import type { LiveQuoteRequest } from './quote-input';

const config = { JT_API_ACCOUNT: 'fixture-account', JT_PRIVATE_KEY: 'fixture-key' };
const shop = { customerCode: 'fixture-customer', password: 'fixture & + mật' };
const account: QuoteAccount = {
  id: 'jt-account',
  merchant_id: 'merchant',
  carrier_code: 'JT',
  environment: 'sandbox',
};
const address: QuoteAddressIds = {
  origin: {
    mapping_version: 'v1',
    province: 'Hồ Chí Minh',
    district: 'Quận 1',
    ward: 'Phường Bến Nghé-028QQ101',
  },
  destination: {
    mapping_version: 'v1',
    province: 'Hà Nội',
    district: null,
    ward: 'Phường Hoàn Kiếm',
  },
};
const request: LiveQuoteRequest = {
  origin: { province_code: 'GSO_ORIGIN', district_code: 'GSO_DISTRICT', ward_code: 'GSO_WARD' },
  destination: { province_code: 'GSO_DEST', district_code: null, ward_code: 'GSO_DEST_WARD' },
  parcel: {
    weight_gram: 550,
    length_cm: 20,
    width_cm: 15,
    height_cm: 10,
    declared_value_vnd: 300_000,
  },
  cod_amount_vnd: 200_000,
  service_codes: null,
  account_ids: null,
};
const md5 = (value: string) => createHash('md5').update(value, 'utf8');
const ok = (data: unknown) => Response.json({ code: '1', data });

function fixture(reply: () => Response, allowed = true) {
  const sent: { url: string; init: RequestInit; signedJson: string }[] = [];
  const transport = new JtClient(
    config,
    async (target, mutation) => {
      assert.equal(target.merchant_id, account.merchant_id);
      assert.equal(target.carrier_account_id, account.id);
      assert.equal(mutation, false);
      return shop;
    },
    async (url, init) => {
      const signedJson = new URLSearchParams(String(init.body)).get('bizContent') ?? '';
      sent.push({ url, init, signedJson });
      return reply();
    }
  );
  const client = dispatchCarrierQuotes('live', null, {
    jt: transport,
    canQuoteJt: async () => allowed,
  });
  const quote = async (input = request, ids = address) => {
    const [result] = await fanOutQuotes(
      client,
      [account],
      input,
      { accountTimeoutMs: 1000, budgetMs: 1000 },
      Date.now(),
      new Map([['JT', { ids }]])
    );
    return result;
  };
  return { sent, quote, client };
}

test('live J&T posts a signed sandbox fee read for the scoped account and mapped route', async () => {
  const f = fixture(() => ok({ price: 100_000, codFee: 0, insuranceFee: 5 }));
  const result = await f.quote();
  assert.equal(result.availability, 'AVAILABLE');
  const evidence = handoffEvidence('JT', result.options[0].normalized);
  assert.deepEqual(result.options, [
    { service_code: 'JT_EXPRESS', total_fee_vnd: 100_000, expires_at: null, sla_days: null },
  ]);
  assert.deepEqual(evidence.fees, []);
  assert.equal(evidence.vat_included, null);
  assert.equal(evidence.handoff.dropoff.status, 'UNVERIFIED');
  assert.equal(f.sent.length, 1);
  const [{ url, init, signedJson }] = f.sent;
  assert.equal(url, JT_SANDBOX + '/webopenplatformapi/api/spmComCost/getComCost');
  assert.equal(init.method, 'POST');
  const headers = new Headers(init.headers);
  assert.equal(headers.get('content-type'), 'application/x-www-form-urlencoded');
  assert.equal(headers.get('digest'), md5(signedJson + config.JT_PRIVATE_KEY).digest('base64'));
  const body = JSON.parse(signedJson);
  assert.deepEqual(body.sender, {
    prov: 'Hồ Chí Minh',
    city: 'Quận 1',
    area: 'Phường Bến Nghé-028QQ101',
  });
  assert.deepEqual(body.receiver, { prov: 'Hà Nội', area: 'Phường Hoàn Kiếm' });
  assert.equal(body.weight, 0.55);
  assert.equal(body.productType, 'EXPRESS');
  assert.equal(body.codMoney, '200000');
});

test('documented price accepts numeric and whole-VND string amounts, not aliases or malformed data', () => {
  assert.equal(readJtFeeTotal({ price: '12500' }), 12_500);
  assert.equal(readJtFeeTotal({ price: 0 }), 0);
  assert.equal(readJtFeeTotal({ price: '12500.00' }), 12_500);
  for (const price of [null, '', ' ', '1e3', '-1', 0.5, -1, '9007199254740992']) {
    assert.equal(readJtFeeTotal({ price }), null);
  }
  assert.equal(readJtFeeTotal({ totalFee: 1 }), null);
  assert.equal(readJtFeeTotal({ freight: 1 }), null);
});

test('separates rejected credentials, malformed fees, upstream failure and local no-send gates', async () => {
  const rejected = fixture(() => Response.json({ code: '145003031' }));
  assert.equal((await rejected.quote()).availability, 'ACCOUNT_ACTION_REQUIRED');
  for (const msg of ['Khối lượng vượt giới hạn', shop.password]) {
    const f = fixture(() => Response.json({ code: '0', msg }));
    const answer = f.client.quote(account, request, new AbortController().signal, address);
    if (msg === shop.password) await assert.rejects(answer, { message: 'PROVIDER_ERROR' });
    else
      assert.deepEqual(await answer, {
        kind: 'UNKNOWN_ERROR',
        reason_code: 'PROVIDER_ERROR',
        refusal_message: msg,
      });
  }
  const malformed = fixture(() => ok({ price: 'oops' }));
  assert.equal((await malformed.quote()).reason_code, 'INVALID_RESPONSE');

  const denied = fixture(() => ok({ price: 1 }), false);
  assert.equal((await denied.quote()).reason_code, 'ADAPTER_UNAVAILABLE');
  assert.equal(denied.sent.length, 0);

  const blocked = fixture(() => ok({ price: 1 }));
  const noMatch = await blocked.quote({ ...request, service_codes: ['OTHER_SERVICE'] });
  assert.equal(noMatch.reason_code, 'NO_MATCHING_SERVICE');
  const unmapped = await blocked.quote(request, {
    ...address,
    destination: { ...address.destination, ward: null },
  });
  assert.equal(unmapped.reason_code, 'ADDRESS_FORMAT_UNSUPPORTED');
  assert.equal(blocked.sent.length, 0);
});

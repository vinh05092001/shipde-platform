import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { GHN_STAGING } from '@shipde/config';
import { GhnAffiliate } from './ghn-affiliate';

const partner = { token: randomUUID(), shopId: '17' };
const phone = '0'.repeat(10);
const otp = '001234';
test('GHN affiliate preserves partner header, customer shop, leading zeroes and carrier TTL', async () => {
  const calls: RequestInit[] = [];
  const client = new GhnAffiliate(GHN_STAGING, async (url, init) => {
    calls.push(init);
    const sending = calls.length === 1;
    assert.equal(
      url,
      GHN_STAGING +
        '/shiip/public-api/v2/shop/' +
        (sending ? 'affiliateOTP' : 'affiliateCreateWithShop')
    );
    return Response.json({ code: 200, data: sending ? { TTL: 173 } : null });
  });
  assert.deepEqual(await client.sendOtp(partner, phone), { kind: 'SENT', ttl: 173 });
  assert.deepEqual(await client.join(partner, phone, otp, 92), { kind: 'GRANTED' });
  assert.deepEqual(
    calls.map((call) => JSON.parse(String(call.body))),
    [
      { phone, language: 'vi' },
      { phone, otp, shop_id: 92 },
    ]
  );
  for (const call of calls) {
    assert.equal(call.method, 'POST');
    assert.equal(call.redirect, 'error');
    assert.equal(new Headers(call.headers).get('ShopId'), partner.shopId);
    assert.equal(new Headers(call.headers).get('Token'), partner.token);
  }
});

test('wrong or expired OTP and wrong owner receive carrier refusal, sensitive echoes are withheld', async () => {
  for (const code of ['OTP_NOT_VALID', 'OTP_EXPIRED', 'CLIENT_NOT_BELONG_OF_SHOP']) {
    for (const message of ['GHN từ chối', phone, otp, partner.token]) {
      const client = new GhnAffiliate(GHN_STAGING, async () =>
        Response.json(
          { code: 400, code_message: code, code_message_value: message },
          { status: 400 }
        )
      );
      assert.deepEqual(await client.join(partner, phone, otp, 92), {
        kind: 'REFUSED',
        code,
        reason: message === 'GHN từ chối' ? message : null,
      });
    }
  }
});
test('5xx, timeout, existing staff and malformed success are uncertain and never retried', async () => {
  for (const reply of [
    () => new Response(null, { status: 503 }),
    () => {
      throw new DOMException('timeout', 'TimeoutError');
    },
    () => Response.json({ code: 400, code_message: 'CLIENT_HAVE_EXISTED' }, { status: 400 }),
    () => Response.json({ code: 200 }),
  ]) {
    let calls = 0;
    const client = new GhnAffiliate(GHN_STAGING, async () => {
      calls++;
      return reply();
    });
    assert.equal((await client.join(partner, phone, otp, 92)).kind, 'UNKNOWN');
    assert.equal(calls, 1);
  }
});

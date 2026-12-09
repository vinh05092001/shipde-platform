import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AppConfig, EmailContent } from '@shipde/config';
import type { VerificationMessage } from '@shipde/contracts';
import { VerificationDelivery } from './otp-channels';

const cfg: Partial<AppConfig> = {
  OTP_CHANNEL_ORDER: ['zns', 'sms', 'email'],
  ZNS_ACCESS_TOKEN: 'fixture',
  ZNS_TEMPLATE_ID_OTP: '1001',
  ESMS_API_KEY: 'fixture',
  ESMS_SECRET_KEY: 'fixture',
  ESMS_BRANDNAME: 'TEST',
};
const login: VerificationMessage = {
  purpose: 'login_otp',
  channel: 'phone',
  recipient: '0900000000',
  otp: '012345',
};
const email = 'verified@example.invalid';

for (const [purpose, path] of [
  ['invitation', '/invite/accept#token=fixture'],
  ['password_reset', '/reset-password?token=fixture'],
  ['account_exists', '/forgot-password'],
] as const) {
  test(`phone ${purpose} uses SMS with the complete link`, async () => {
    const { delivery, posts, emails } = provider([{ CodeResult: '100', SMSID: 'receipt' }]);
    const link = `https://example.invalid${path}`;
    assert.deepEqual(
      await delivery.send({ channel: 'phone', recipient: login.recipient, purpose, link }),
      {
        outcome: 'SENT',
        providerMessageId: 'receipt',
      }
    );
    assert.equal(posts.length, 1);
    assert.equal(new URL(posts[0].url).hostname, 'rest.esms.vn');
    assert.equal(posts[0].body.Phone, '84900000000');
    assert.ok(String(posts[0].body.Content).includes(link));
    assert.equal(emails.length, 0);
  });
}

test('phone verification and login accept only OTPs, and links cannot use the ZNS OTP template', async () => {
  const { delivery, posts } = provider([]);
  for (const purpose of ['login_otp', 'account_verification'] as const) {
    const message = {
      channel: 'phone' as const,
      recipient: login.recipient,
      purpose,
      link: 'https://example.invalid/',
    };
    assert.equal((await delivery.send(message, email)).outcome, 'NOT_CONFIGURED');
  }
  assert.equal(posts.length, 0);
  const znsOnly = provider([], { ...cfg, ESMS_API_KEY: undefined });
  const link = {
    channel: 'phone' as const,
    recipient: login.recipient,
    purpose: 'password_reset' as const,
    link: 'https://example.invalid/',
  };
  assert.equal((await znsOnly.delivery.send(link)).outcome, 'NOT_CONFIGURED');
  assert.equal(znsOnly.posts.length, 0);
});

test('SMS-only order sends an email login OTP to the verified phone first', async () => {
  const { delivery, posts, emails } = provider([{ CodeResult: '100', SMSID: 'receipt' }], {
    ...cfg,
    OTP_CHANNEL_ORDER: ['sms'],
  });
  assert.equal(
    (await delivery.send({ ...login, channel: 'email', recipient: email }, login.recipient))
      .providerMessageId,
    'receipt'
  );
  assert.equal(posts.length, 1);
  assert.equal(emails.length, 0);
});

function provider(replies: unknown[], config = cfg) {
  const posts: { url: string; headers: Headers; body: Record<string, unknown> }[] = [];
  const emails: EmailContent[] = [];
  const delivery = new VerificationDelivery(
    config,
    async (content) => {
      emails.push(content);
      return { outcome: 'SENT', providerMessageId: 'mail-id' };
    },
    async (url, init) => {
      posts.push({ url, headers: new Headers(init.headers), body: JSON.parse(String(init.body)) });
      const response = replies.shift();
      if (response instanceof Error) throw response;
      return response instanceof Response ? response : Response.json(response);
    }
  );
  return { delivery, posts, emails };
}
test('ZNS uses its approved OTP template and eSMS receives the same code after rejection', async () => {
  const { delivery, posts, emails } = provider([
    { error: -118 },
    { CodeResult: '100', SMSID: 'sms-id' },
  ]);
  assert.deepEqual(await delivery.send(login, email), {
    outcome: 'SENT',
    providerMessageId: 'sms-id',
  });
  assert.equal(posts.length, 2);
  assert.equal(emails.length, 0);
  const [zns, sms] = posts;
  assert.equal(zns.url, 'https://business.openapi.zalo.me/message/template');
  assert.equal(zns.headers.get('access_token'), cfg.ZNS_ACCESS_TOKEN);
  assert.deepEqual(zns.body, {
    phone: '84900000000',
    template_id: '1001',
    template_data: { otp: '012345' },
    tracking_id: zns.body.tracking_id,
  });
  assert.match(String(zns.body.tracking_id), /^[a-z0-9]{32}$/);
  assert.equal(
    sms.url,
    'https://rest.esms.vn/MainService.svc/json/SendMultipleMessage_V4_post_json/'
  );
  assert.deepEqual(sms.body, {
    Phone: '84900000000',
    ApiKey: 'fixture',
    SecretKey: 'fixture',
    Brandname: 'TEST',
    SmsType: '2',
    Content: 'Ma xac thuc ShipDe cua ban la 012345',
    RequestId: sms.body.RequestId,
  });
});
test('ZNS acceptance stops delivery; unconfigured ZNS and rejected SMS permit verified email fallback', async () => {
  const first = provider([{ error: 0, data: { msg_id: 'z-id' } }]);
  assert.deepEqual(await first.delivery.send(login, email), {
    outcome: 'SENT',
    providerMessageId: 'z-id',
  });
  assert.equal(first.posts.length, 1);
  const { delivery, posts, emails } = provider([{ CodeResult: '101' }], {
    ...cfg,
    ZNS_ACCESS_TOKEN: undefined,
  });
  assert.deepEqual(await delivery.send(login, email), {
    outcome: 'SENT',
    providerMessageId: 'mail-id',
  });
  assert.equal(posts.length, 1);
  assert.equal(emails[0].to, email);
  assert.equal(emails[0].body, login.otp);
});
test('timeouts, missing receipts, ambiguous codes and HTTP 5xx stop all further channels', async () => {
  for (const response of [
    new Error('timeout'),
    { error: 0, data: {} },
    { error: -201 },
    new Response('', { status: 503 }),
    new Response('invalid'),
  ]) {
    const { delivery, posts, emails } = provider([response]);
    assert.equal((await delivery.send(login, email)).outcome, 'UNKNOWN');
    assert.equal(posts.length, 1);
    assert.equal(emails.length, 0);
  }
});
test('eSMS duplicate request id holds the OTP on both success and error HTTP responses', async () => {
  for (const status of [200, 400]) {
    const { delivery, emails } = provider([Response.json({ CodeResult: '124' }, { status })], {
      ...cfg,
      OTP_CHANNEL_ORDER: ['sms', 'email'],
    });
    assert.equal((await delivery.send(login, email)).outcome, 'UNKNOWN');
    assert.equal(emails.length, 0);
  }
});
test('account verification stays bound to the requested destination; links and tokens use SMTP directly', async () => {
  const { delivery, posts, emails } = provider([], { OTP_CHANNEL_ORDER: ['sms', 'email'] });
  assert.equal(
    (await delivery.send({ ...login, purpose: 'account_verification' }, email)).outcome,
    'NOT_CONFIGURED'
  );
  assert.equal(posts.length, 0);
  assert.equal(emails.length, 0);
  for (const m of [
    { token: 'verification-fixture' },
    {
      link: 'https://example.invalid/reset-password?token=fixture',
      purpose: 'password_reset' as const,
    },
  ]) {
    assert.equal(
      (await delivery.send({ channel: 'email', recipient: email, ...m })).outcome,
      'SENT'
    );
    assert.equal(emails.at(-1)?.body, m.token || m.link);
  }
});
test('a phone recipient uses ZNS then SMS even under the default email-only order', async () => {
  for (const purpose of ['login_otp', 'account_verification'] as const) {
    const { delivery, posts, emails } = provider(
      [{ error: -118 }, { CodeResult: '100', SMSID: 's' }],
      {
        ...cfg,
        OTP_CHANNEL_ORDER: ['email'],
      }
    );
    assert.deepEqual(await delivery.send({ ...login, purpose }, email), {
      outcome: 'SENT',
      providerMessageId: 's',
    });
    assert.deepEqual(
      posts.map((p) => new URL(p.url).hostname),
      ['business.openapi.zalo.me', 'rest.esms.vn']
    );
    assert.equal(emails.length, 0);
  }
});
test('a phone login tries phone channels before the verified email, whatever the order says', async () => {
  const accepted = provider([{ error: 0, data: { msg_id: 'z-id' } }], {
    ...cfg,
    OTP_CHANNEL_ORDER: ['email', 'zns', 'sms'],
  });
  assert.deepEqual(await accepted.delivery.send(login, email), {
    outcome: 'SENT',
    providerMessageId: 'z-id',
  });
  assert.equal(accepted.emails.length, 0);
  const rejected = provider([{ error: -118 }, { CodeResult: '101' }], {
    ...cfg,
    OTP_CHANNEL_ORDER: ['email', 'zns', 'sms'],
  });
  assert.equal((await rejected.delivery.send(login, email)).outcome, 'SENT');
  assert.equal(rejected.posts.length, 2);
  assert.equal(rejected.emails[0]?.to, email);
});

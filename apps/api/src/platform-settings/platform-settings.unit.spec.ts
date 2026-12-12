import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { GHN_PRODUCTION, GHN_STAGING, JT_PRODUCTION, JT_SANDBOX } from '@shipde/config';
import { JtClient } from '../jt/jt-client';
import { GhnModule } from '../ghn/ghn.module';
import { command, settingKey, suffix } from './platform-setting-values';
import { checkPlatformCarrier } from './platform-settings-probe';
import { fallback, PlatformSettingsRuntime } from './platform-settings-runtime';

test('J&T provider starts unavailable while the initial credential read hangs', async () => {
  let reads = 0;
  const settings = new PlatformSettingsRuntime(
    {
      platformSetting: {
        findUnique: () => {
          reads++;
          return new Promise(() => {});
        },
      },
    } as never,
    {} as never
  );
  try {
    const providers = Reflect.getMetadata('providers', GhnModule);
    const factory = providers.find((p: { provide?: unknown }) => p.provide === JtClient).useFactory;
    const client = await Promise.race([
      factory({ CARRIER_MODE: 'live', JT_API_BASE_URL: JT_SANDBOX }, {}, {}, {}, settings),
      delay(500, null, { ref: false }),
    ]);
    assert.ok(client instanceof JtClient, 'bootstrap waited for the credential query');
    assert.equal(client.configured, false);
    assert.equal(reads, 1);
  } finally {
    settings.onModuleDestroy();
  }
});

test('rejects unknown properties, short credentials and string flags', () => {
  assert.throws(() => settingKey('__proto__'));
  assert.throws(() => command('maps_embed', { revision: null, value: 'false' }));
  assert.throws(() =>
    command('google_maps_browser', { revision: null, value: { primary: '1234' } })
  );
  assert.throws(() =>
    command('ghn_sandbox', {
      revision: null,
      value: { primary: 'dummy-token', secondary: '42', password: 'x' },
    })
  );
  assert.equal(suffix('1234'), null);
  assert.equal(suffix('12345'), '2345');
});

test('GHN fallback selects a complete pair for the selected environment', () => {
  const legacy = {
    GHN_PARTNER_TOKEN_STAGING: 'legacy-staging',
    GHN_PARTNER_SHOP_ID_STAGING: '1',
    GHN_PARTNER_TOKEN_PRODUCTION: 'legacy-prod',
    GHN_PARTNER_SHOP_ID_PRODUCTION: '2',
  };
  assert.deepEqual(fallback('ghn_sandbox', legacy), { primary: 'legacy-staging', secondary: '1' });
  assert.deepEqual(fallback('ghn_production', legacy), { primary: 'legacy-prod', secondary: '2' });
  const sandbox = {
    ...legacy,
    GHN_PARTNER_TOKEN_SANDBOX: 'legacy-sandbox',
    GHN_PARTNER_SHOP_ID_SANDBOX: '3',
  };
  assert.deepEqual(fallback('ghn_sandbox', sandbox), { primary: 'legacy-sandbox', secondary: '3' });
  const partial = { ...sandbox, GHN_SANDBOX_PARTNER_TOKEN: 'canonical' };
  assert.equal(fallback('ghn_sandbox', partial), null);
  assert.deepEqual(fallback('ghn_sandbox', { ...partial, GHN_SANDBOX_PARTNER_SHOP_ID: '4' }), {
    primary: 'canonical',
    secondary: '4',
  });
});

test('legacy J&T credentials fall back only for configured origin', () => {
  const env = {
    JT_API_BASE_URL: JT_PRODUCTION,
    JT_API_ACCOUNT: 'env-account',
    JT_PRIVATE_KEY: 'env-key',
  };
  assert.equal(fallback('jt_sandbox', env), null);
  assert.deepEqual(fallback('jt_production', env), {
    primary: 'env-key',
    secondary: 'env-account',
  });
});

test('J&T resolves platform pair per request, does not send or downgrade after clear/error', async () => {
  const sent: string[] = [];
  let pair: { apiAccount: string; key: string } | null = {
    apiAccount: 'first',
    key: 'dummy-first',
  };
  let fail = false;
  const jt = new JtClient(
    { JT_API_BASE_URL: JT_SANDBOX, JT_API_ACCOUNT: 'legacy', JT_PRIVATE_KEY: 'dummy-fallback' },
    async () => ({ customerCode: 'synthetic-shop', password: 'dummy-fixture' }),
    async (url, init) => {
      assert.ok(url.startsWith(JT_SANDBOX + '/'));
      sent.push(new Headers(init.headers).get('apiAccount')!);
      return Response.json({ code: 1, data: { billCode: 'SYNTHETIC' } });
    },
    2000,
    async (environment) => {
      assert.equal(environment, 'sandbox');
      if (fail) throw new Error('unreadable fixture');
      return pair;
    }
  );
  const target = {
    carrier_code: 'JT',
    environment: 'sandbox',
    merchant_id: 'm',
    carrier_account_id: 'a',
  };
  assert.equal((await jt.call(target, '/logistics/trace', {})).kind, 'OK');
  pair = { apiAccount: 'rotated', key: 'dummy-rotated' };
  assert.equal((await jt.call(target, '/logistics/trace', {})).kind, 'OK');
  assert.equal(
    (await jt.call({ ...target, environment: 'production' }, '/logistics/trace', {})).kind,
    'NOT_SENT'
  );
  pair = null;
  assert.equal((await jt.call(target, '/logistics/trace', {})).kind, 'NOT_SENT');
  fail = true;
  assert.deepEqual(await jt.call(target, '/logistics/trace', {}), {
    kind: 'NOT_SENT',
    failure_code: 'CARRIER_UNAVAILABLE',
  });
  assert.deepEqual(sent, ['first', 'rotated']);
});

test('GHN checks only the chosen environment and exact partner shop with the saved Token', async () => {
  const value = { primary: 'fake-ghn-key', secondary: '42' };
  for (const [key, base] of [
    ['ghn_production', GHN_PRODUCTION],
    ['ghn_sandbox', GHN_STAGING],
  ] as const) {
    const result = await checkPlatformCarrier(key, value, async (url, init) => {
      assert.equal(new URL(url).origin, base);
      assert.equal(new URL(url).pathname, '/shiip/public-api/v2/shop/all');
      assert.equal(init.method, 'GET');
      assert.equal(init.redirect, 'error');
      assert.equal(new Headers(init.headers).get('Token'), value.primary);
      return Response.json({ code: 200, data: { shops: [{ _id: '42' }] } });
    });
    assert.equal(result, 'VERIFIED');
  }
  assert.equal(
    await checkPlatformCarrier('ghn_sandbox', value, async () =>
      Response.json({ code: 200, data: { shops: [{ _id: '24' }] } })
    ),
    'DENIED'
  );
  assert.equal(
    await checkPlatformCarrier(
      'ghn_sandbox',
      value,
      async () => new Response(null, { status: 429 })
    ),
    'UNAVAILABLE'
  );
});

test('GHN partner fallback reads both configured env name styles and legacy staging aliases per environment', () => {
  const sandbox = { primary: 'sandbox-token', secondary: '101' };
  assert.deepEqual(
    fallback('ghn_sandbox', {
      GHN_PARTNER_TOKEN_SANDBOX: 'sandbox-token',
      GHN_PARTNER_SHOP_ID_SANDBOX: '101',
    }),
    sandbox
  );
  assert.deepEqual(
    fallback('ghn_sandbox', {
      GHN_PARTNER_TOKEN_STAGING: 'sandbox-token',
      GHN_PARTNER_SHOP_ID_STAGING: '101',
    }),
    sandbox
  );
  assert.deepEqual(
    fallback('ghn_production', {
      GHN_PARTNER_TOKEN_PRODUCTION: 'prod-token',
      GHN_PARTNER_SHOP_ID_PRODUCTION: '202',
    }),
    { primary: 'prod-token', secondary: '202' }
  );
  assert.equal(
    fallback('ghn_production', {
      GHN_PARTNER_TOKEN_SANDBOX: 'sandbox-token',
      GHN_PARTNER_SHOP_ID_SANDBOX: '101',
    }),
    null
  );
  assert.deepEqual(
    fallback('ghn_sandbox', { GHN_SANDBOX_PARTNER_TOKEN: 'x', GHN_SANDBOX_PARTNER_SHOP_ID: '1' }),
    { primary: 'x', secondary: '1' }
  );
  assert.equal(fallback('ghn_sandbox', {}), null);
});

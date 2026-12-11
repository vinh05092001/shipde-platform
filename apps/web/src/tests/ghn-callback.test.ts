import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createHmac } from 'node:crypto';
import {
  deriveGhnAuthorization,
  ghnCallbackUrl,
} from '../features/carriers/webhook-secret/ghn-callback';

const KEY_HEX = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
const ACCOUNT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';

describe('GHN callback setup', () => {
  test('browser HMAC matches the receiver contract over decoded bytes (not hex text)', async () => {
    const expected = createHmac('sha256', Buffer.from(KEY_HEX, 'hex'))
      .update('shipde:ghn:native-status-callback:v1', 'utf8')
      .digest('hex');
    assert.equal(await deriveGhnAuthorization(KEY_HEX, 23), `Bearer v23.${expected}`);
  });

  test('rejects malformed keys and versions outside the receiver contract', async () => {
    await assert.rejects(deriveGhnAuthorization('00', 1));
    await assert.rejects(deriveGhnAuthorization(KEY_HEX, 0));
    await assert.rejects(deriveGhnAuthorization(KEY_HEX, 1.5));
    await assert.rejects(deriveGhnAuthorization(KEY_HEX, 1000000));
  });

  test('uses the configured HTTPS API base and normalizes the account ID', () => {
    assert.equal(
      ghnCallbackUrl('https://api.example.test/base/', ACCOUNT.toUpperCase()),
      `https://api.example.test/base/api/v1/carrier-webhooks/ghn/${ACCOUNT}`
    );
    assert.equal(ghnCallbackUrl(undefined, ACCOUNT), null);
    assert.equal(ghnCallbackUrl('http://api.example.test', ACCOUNT), null);
    assert.equal(ghnCallbackUrl('https://api.example.test/?token=fixture', ACCOUNT), null);
    assert.equal(ghnCallbackUrl('https://api.example.test', 'invalid'), null);
  });
});

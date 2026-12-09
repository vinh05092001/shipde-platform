import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateConfig, formatStructuredLog } from '@shipde/config';
import {
  createVerificationAdapter,
  UnavailableVerificationAdapter,
} from '../auth/default-verification-adapter';

const fixture = 'test-only'.repeat(5);
const prod = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgresql://db/test',
  REDIS_HOST: 'redis',
  REDIS_PORT: '6379',
  S3_ENDPOINT: 'https://storage.invalid',
  S3_REGION: 'test',
  S3_ACCESS_KEY: fixture,
  S3_SECRET_KEY: fixture,
  S3_BUCKET: 'test',
  MFA_ENCRYPTION_KEY: fixture,
  AUTH_TOKEN_SECRET: fixture,
  AUDIT_IDENTIFIER_HMAC_KEY: fixture,
  CARRIER_VAULT_KEY: 'c'.repeat(64),
  NOTIFICATION_EMAIL_PROVIDER_MODE: 'smtp',
  VERIFICATION_DELIVERY_PROVIDER: 'smtp',
};
const smtp = {
  SMTP_HOST: 'smtp.example.invalid',
  SMTP_PORT: '587',
  SMTP_SECURE: 'starttls',
  SMTP_USER: 'test',
  SMTP_PASS: fixture,
  SMTP_FROM: 'Ship Dễ <mail@example.invalid>',
  SMTP_TIMEOUT_MS: '5000',
};

test('production API validates incomplete SMTP and disables only verification delivery', () => {
  assert.doesNotThrow(() => validateConfig({ ...prod, ...smtp }));
  for (const key of Object.keys(smtp)) {
    const env = { ...prod, ...smtp, [key]: undefined };
    const config = validateConfig(env);
    const logs: string[] = [];
    const adapter = createVerificationAdapter(config, env, (line) => logs.push(line));
    assert.ok(adapter instanceof UnavailableVerificationAdapter);
    assert.equal(logs.length, 1);
    assert.ok(logs[0].includes(key));
    assert.doesNotMatch(logs[0], /test-only|smtp\.example\.invalid|mail@example\.invalid/);
    assert.throws(() => validateConfig(env, 'worker'), new RegExp(key));
  }
});

test('rejects invalid TLS modes, ports, sender injection, deadlines and duplicate or unknown channels', () => {
  for (const [key, value] of Object.entries({
    SMTP_PORT: '65536',
    SMTP_SECURE: 'plain',
    SMTP_FROM: 'test@example.invalid\r\nBcc: bad@example.invalid',
    SMTP_TIMEOUT_MS: '0',
    OTP_CHANNEL_ORDER: 'sms,sms',
  })) {
    assert.throws(() => validateConfig({ ...prod, ...smtp, [key]: value }), new RegExp(key));
  }
  assert.throws(
    () => validateConfig({ ...prod, ...smtp, OTP_CHANNEL_ORDER: 'fax' }),
    /OTP_CHANNEL_ORDER/
  );
});

test('structured provider metadata masks the SMTP password, login and full recipient', () => {
  const output = formatStructuredLog({
    service: 'mail',
    level: 'info',
    message: 'Delivery attempt',
    metadata: {
      SMTP_PASS: fixture,
      SMTP_USER: 'sender@example.invalid',
      recipient: 'recipient@example.invalid',
    },
  });
  for (const value of [fixture, 'sender@example.invalid', 'recipient@example.invalid'])
    assert.ok(!output.includes(value));
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateConfig, formatStructuredLog } from '@shipde/config';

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
  NOTIFICATION_EMAIL_PROVIDER_MODE: 'smtp',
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

test('production SMTP requires every setting and reports only the missing field', () => {
  assert.doesNotThrow(() => validateConfig({ ...prod, ...smtp }));
  for (const key of Object.keys(smtp)) {
    assert.throws(
      () => validateConfig({ ...prod, ...smtp, [key]: ' ' }),
      (err: Error) => err.message.includes(key) && !err.message.includes(fixture)
    );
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

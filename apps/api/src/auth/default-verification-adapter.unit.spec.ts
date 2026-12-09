import type { AppConfig } from '@shipde/config';
import { Logger } from '@nestjs/common';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ProviderVerificationAdapter } from './default-verification-adapter';

for (const environment of ['production', 'development']) {
  test(`fallback logs are safe in ${environment}`, async (t) => {
    const previousEnvironment = process.env.NODE_ENV;
    const calls: unknown[][] = [];
    const capture = (...args: unknown[]) => {
      calls.push(args);
    };
    t.mock.method(Logger.prototype, 'log', capture);
    t.mock.method(Logger.prototype, 'warn', capture);
    const recipient = 'verification-fixture@example.invalid';
    const token = 'fixture-verification-token';
    const otp = '654321';

    try {
      process.env.NODE_ENV = environment;
      const res = await new ProviderVerificationAdapter({
        NODE_ENV: environment,
      } as AppConfig).sendVerification({
        channel: 'email',
        recipient,
        token,
        otp,
        link: 'https://example.invalid/verification-fixture',
      });

      assert.deepEqual(res, { success: false, messageId: '' });
      assert.equal(calls.length, 1);
      const logged = calls.flat().map(String).join('\n');
      const verificationData = [recipient, token, otp, 'verification-fixture'];
      assert.equal(
        verificationData.some((value) => logged.includes(value)),
        false
      );
    } finally {
      if (previousEnvironment === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = previousEnvironment;
      }
    }
  });
}

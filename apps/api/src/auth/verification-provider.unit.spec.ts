import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { AppConfig } from '@shipde/config';
import { AuthModule } from './auth.module';
import { VERIFICATION_ADAPTER } from './auth.tokens';
import {
  createVerificationAdapter,
  DefaultVerificationAdapter,
} from './default-verification-adapter';

// Prior P1 #19: the stub verification adapter must never report success in production.

const config = (NODE_ENV: AppConfig['NODE_ENV']) => ({ NODE_ENV }) as AppConfig;

it('refuses to start in production without a real email/SMS provider', () => {
  assert.throws(
    () => createVerificationAdapter(config('production'), {}),
    /VERIFICATION_DELIVERY_PROVIDER/
  );
  assert.throws(
    () =>
      createVerificationAdapter(config('production'), { VERIFICATION_DELIVERY_PROVIDER: 'stub' }),
    /VERIFICATION_DELIVERY_PROVIDER/
  );
});

it('keeps the stub in development and test, and rejects unknown providers', () => {
  assert.ok(
    createVerificationAdapter(config('development'), {}) instanceof DefaultVerificationAdapter
  );
  assert.ok(createVerificationAdapter(config('test'), {}) instanceof DefaultVerificationAdapter);
  assert.throws(
    () =>
      createVerificationAdapter(config('development'), {
        VERIFICATION_DELIVERY_PROVIDER: 'carrier-pigeon',
      }),
    /VERIFICATION_DELIVERY_PROVIDER/
  );
});

it('AuthModule builds the adapter through the startup check', () => {
  const providers = Reflect.getMetadata('providers', AuthModule) as Array<{
    provide?: unknown;
    useFactory?: unknown;
    useClass?: unknown;
  }>;
  const binding = providers.find((p) => p.provide === VERIFICATION_ADAPTER);
  assert.ok(binding?.useFactory, 'VERIFICATION_ADAPTER is a factory, not the bare stub class');
  assert.equal(binding?.useClass, undefined);
});

it('the stub reports failure if it ever runs in production', async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    const result = await new DefaultVerificationAdapter().sendVerification({
      channel: 'email',
      recipient: 'x@example.invalid',
    });
    assert.equal(result.success, false);
  } finally {
    process.env.NODE_ENV = previous;
  }
});

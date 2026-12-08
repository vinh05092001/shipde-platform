import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { AppConfig } from '@shipde/config';
import { HealthService } from '../health/health.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import type { RedisService } from '../redis/redis.service';
import type { StorageService } from '../storage/storage.service';
import { AuthModule } from './auth.module';
import { AuthService, CanonicalApiException } from './auth.service';
import { VERIFICATION_ADAPTER } from './auth.tokens';
import {
  createVerificationAdapter,
  DefaultVerificationAdapter,
  UnavailableVerificationAdapter,
} from './default-verification-adapter';
import { RateLimitService } from './rate-limit.service';

// Prior P1 #19: without a real email/SMS provider the API keeps running, but verification never
// reports success: every send and every flow that needs one answers 503 VERIFICATION_UNAVAILABLE.

const config = (NODE_ENV: AppConfig['NODE_ENV']) => ({ NODE_ENV }) as AppConfig;
const unavailable = (e: unknown) =>
  e instanceof CanonicalApiException &&
  e.getStatus() === 503 &&
  e.code === 'VERIFICATION_UNAVAILABLE';

it('starts in production with the stub, logging one clear error instead of refusing', () => {
  const logged: string[] = [];
  const adapter = createVerificationAdapter(config('production'), {}, (l) => logged.push(l));
  assert.ok(adapter instanceof UnavailableVerificationAdapter);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /"level":"error"/);
  assert.match(logged[0], /VERIFICATION_DELIVERY_PROVIDER=stub/);
});

it('treats an unknown provider value the same way in any environment', () => {
  const logged: string[] = [];
  const adapter = createVerificationAdapter(
    config('development'),
    { VERIFICATION_DELIVERY_PROVIDER: 'carrier-pigeon' },
    (l) => logged.push(l)
  );
  assert.ok(adapter instanceof UnavailableVerificationAdapter);
  assert.equal(logged.length, 1);
  assert.doesNotMatch(logged[0], /carrier-pigeon/, 'the raw value is not echoed');
});

it('keeps the stub in development and test without logging', () => {
  const logged: string[] = [];
  for (const env of ['development', 'test'] as const) {
    const adapter = createVerificationAdapter(config(env), {}, (l) => logged.push(l));
    assert.ok(adapter instanceof DefaultVerificationAdapter);
  }
  assert.deepEqual(logged, []);
});

it('every send through the unavailable adapter is a canonical 503, never success', async () => {
  await assert.rejects(
    new UnavailableVerificationAdapter().sendVerification({ channel: 'email', recipient: 'x@y.z' }),
    unavailable
  );
});

it('verification flows fail before any account lookup, so existence is not revealed', async () => {
  const lookups: string[] = [];
  const refuse = (name: string) => async () => {
    lookups.push(name);
    throw new Error('must not be reached');
  };
  const prisma = {
    user: { findFirst: refuse('user.findFirst'), findMany: refuse('user.findMany') },
  } as unknown as PrismaService;
  const auth = new AuthService(
    prisma,
    new RateLimitService(),
    new UnavailableVerificationAdapter(),
    {
      AUTH_LOGIN_OTP_ENABLED: true,
    } as AppConfig
  );
  await assert.rejects(
    auth.forgotPassword({ identifier: 'someone@example.test' }, '192.0.2.1', 'c'),
    unavailable
  );
  await assert.rejects(
    auth.register(
      {
        merchant_name: 'Shop',
        full_name: 'Owner',
        email: 'someone@example.test',
        password: 'SecurePassword123!',
        terms_accepted: true,
        terms_version: '2026.1',
      },
      '192.0.2.1',
      'c'
    ),
    unavailable
  );
  await assert.rejects(
    auth.resendVerification(
      { identifier: 'someone@example.test', channel: 'email' },
      '192.0.2.1',
      'c'
    ),
    unavailable
  );
  await assert.rejects(
    auth.requestLoginOtp({ identifier: '0912345678' }, '192.0.2.1', 'c'),
    unavailable
  );
  assert.deepEqual(lookups, []);
});

it('readiness flags verification delivery as down without withdrawing the API', async () => {
  const up = { checkReadiness: async () => 'up' as const };
  const health = new HealthService(
    up as unknown as PrismaService,
    up as unknown as RedisService,
    up as unknown as StorageService,
    { isReady: () => true } as unknown as RbacService,
    new UnavailableVerificationAdapter()
  );
  const { isReady, checks } = await health.checkReadiness();
  assert.equal(isReady, true);
  assert.equal(checks.verification_delivery, 'down');
});

it('AuthModule builds the adapter through the provider check', () => {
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

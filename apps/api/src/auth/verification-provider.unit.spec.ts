import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { it } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { Test } from '@nestjs/testing';
import type { AppConfig } from '@shipde/config';
import type { IVerificationDeliveryAdapter, VerificationMessage } from '@shipde/contracts';
import request from 'supertest';
import { HealthController } from '../health/health.controller';
import { HealthService } from '../health/health.service';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import { RedisService } from '../redis/redis.service';
import { StorageService } from '../storage/storage.service';
import { AuthModule } from './auth.module';
import { AuthService, CanonicalApiException } from './auth.service';
import { VERIFICATION_ADAPTER } from './auth.tokens';
import {
  createVerificationAdapter,
  DefaultVerificationAdapter,
  ProviderVerificationAdapter,
  UnavailableVerificationAdapter,
} from './default-verification-adapter';
import type { VerificationDelivery } from './otp-channels';
import { RateLimitService } from './rate-limit.service';

// Prior P1 #19: without a real email/SMS provider the API keeps running, but verification never
// reports success: every send and every flow that needs one answers 503 VERIFICATION_UNAVAILABLE.

const config = (NODE_ENV: AppConfig['NODE_ENV']) => ({ NODE_ENV }) as AppConfig;
const unavailable = (e: unknown) =>
  e instanceof CanonicalApiException &&
  e.getStatus() === 503 &&
  e.code === 'VERIFICATION_UNAVAILABLE';

it('logs actionable startup field names in production with a missing or stub selector', () => {
  for (const provider of [undefined, ' ', 'stub']) {
    const logged: string[] = [];
    const adapter = createVerificationAdapter(
      config('production'),
      { VERIFICATION_DELIVERY_PROVIDER: provider },
      (l) => logged.push(l)
    );
    assert.ok(adapter instanceof UnavailableVerificationAdapter);
    assert.equal(logged.length, 1);
    const entry = JSON.parse(logged[0]);
    assert.equal(entry.level, 'error');
    assert.match(entry.message, /VERIFICATION_DELIVERY_PROVIDER/);
    assert.match(entry.message, provider === 'stub' ? /stub/ : /missing/);
    assert.match(entry.message, /NOTIFICATION_EMAIL_PROVIDER_MODE/);
    assert.match(entry.message, /SMTP_HOST/);
    assert.match(entry.message, /verification_delivery down/);
  }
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

const up = { checkReadiness: async () => 'up' as const };
const rbac = { isReady: () => true };

async function withMode(mode: AppConfig['NODE_ENV'], run: () => Promise<void>) {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = mode;
  try {
    await run();
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
}

it('development and test keep the stub ready and unavailable delivery advisory', async () => {
  for (const mode of ['development', 'test'] as const) {
    await withMode(mode, async () => {
      for (const [adapter, expected] of [
        [new DefaultVerificationAdapter(), 'up'],
        [new UnavailableVerificationAdapter(), 'down'],
        [undefined, 'up'],
      ] as const) {
        const health = new HealthService(
          up as unknown as PrismaService,
          up as unknown as RedisService,
          up as unknown as StorageService,
          rbac as unknown as RbacService,
          adapter
        );
        const { isReady, checks } = await health.checkReadiness();
        assert.equal(isReady, true);
        assert.equal(checks.verification_delivery, expected);
      }
    });
  }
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

// FEAT-COM-10: real SMTP/ZNS/SMS delivery plugs into the same provider check.
const smtpSettings = {
  NOTIFICATION_EMAIL_PROVIDER_MODE: 'smtp',
  SMTP_HOST: 'smtp.example.invalid',
  SMTP_PORT: 587,
  SMTP_SECURE: 'starttls',
  SMTP_USER: 'fixture-user',
  SMTP_PASS: 'fixture-secret-value',
  SMTP_FROM: 'ShipDe <sender@example.invalid>',
  SMTP_TIMEOUT_MS: 10000,
} as const;

it('selects the SMTP/ZNS/SMS adapter only when every SMTP setting is present', () => {
  const logged: string[] = [];
  for (const NODE_ENV of ['production', 'development'] as const) {
    const adapter = createVerificationAdapter(
      { NODE_ENV, ...smtpSettings } as AppConfig,
      { VERIFICATION_DELIVERY_PROVIDER: 'smtp' },
      (l) => logged.push(l)
    );
    assert.ok(adapter instanceof ProviderVerificationAdapter);
    assert.notEqual((adapter as { available?: boolean }).available, false);
  }
  assert.deepEqual(logged, []);
});

it('smtp with incomplete settings fails closed at startup without echoing values', async () => {
  for (const missing of ['NOTIFICATION_EMAIL_PROVIDER_MODE', 'SMTP_HOST', 'SMTP_PASS'] as const) {
    const logged: string[] = [];
    const settings: Record<string, unknown> = { NODE_ENV: 'production', ...smtpSettings };
    delete settings[missing];
    const adapter = createVerificationAdapter(
      settings as unknown as AppConfig,
      { VERIFICATION_DELIVERY_PROVIDER: 'smtp' },
      (l) => logged.push(l)
    );
    assert.ok(adapter instanceof UnavailableVerificationAdapter, missing);
    assert.equal(logged.length, 1);
    assert.ok(logged[0].includes(missing));
    assert.doesNotMatch(logged[0], /fixture-secret-value|smtp\.example\.invalid/);
    await assert.rejects(
      adapter.sendVerification({ channel: 'email', recipient: 'x@y.z' }),
      unavailable
    );
  }
});

it('production returns HTTP 503 for unconfigured verification while liveness stays HTTP 200', async () => {
  const log = () => {};
  const smtp = { VERIFICATION_DELIVERY_PROVIDER: 'smtp' };
  const readyConfig = { NODE_ENV: 'production', ...smtpSettings } as const;
  const make = (adapter: IVerificationDeliveryAdapter | undefined) =>
    adapter ? [{ provide: VERIFICATION_ADAPTER, useValue: adapter }] : [];
  await withMode('production', async () => {
    for (const [adapter, expected] of [
      [createVerificationAdapter(config('production'), {}, log), 503],
      [
        createVerificationAdapter(readyConfig, { VERIFICATION_DELIVERY_PROVIDER: 'disabled' }, log),
        503,
      ],
      [createVerificationAdapter({ ...readyConfig, SMTP_PASS: undefined }, smtp, log), 503],
      [new DefaultVerificationAdapter(), 503],
      [undefined, 503],
      [createVerificationAdapter(readyConfig, smtp, log), 200],
    ] as const) {
      const module = await Test.createTestingModule({
        controllers: [HealthController],
        providers: [
          HealthService,
          { provide: PrismaService, useValue: up },
          { provide: RedisService, useValue: up },
          { provide: StorageService, useValue: up },
          { provide: RbacService, useValue: rbac },
          ...make(adapter),
        ],
      }).compile();
      const app = module.createNestApplication({ logger: false });
      try {
        await app.init();
        const http = request(app.getHttpServer());
        const live = await http.get('/health/live').expect(200);
        assert.equal(live.body.status, 'ok');
        const ready = await http.get('/health/ready').expect(expected);
        assert.equal(ready.body.status, expected === 200 ? 'ok' : 'error');
        assert.deepEqual(ready.body.checks, {
          database: 'up',
          redis: 'up',
          storage: 'up',
          rbac: 'up',
          verification_delivery: expected === 200 ? 'up' : 'down',
        });
        assert.doesNotMatch(JSON.stringify(ready.body), /SMTP_PASS|fixture-secret-value/);
      } finally {
        await app.close();
      }
    }
  });
});

it('the provider adapter reports success only for an acknowledged submission', async () => {
  const outcomes = [
    { outcome: 'SENT', providerMessageId: 'mail-id' },
    { outcome: 'FAILED', errorCode: 'EMAIL_DELIVERY_FAILED' },
    { outcome: 'UNKNOWN', errorCode: 'SMTP_TIMEOUT' },
    { outcome: 'NOT_CONFIGURED', errorCode: 'PROVIDER_NOT_CONFIGURED' },
  ];
  const results = [];
  for (const outcome of outcomes) {
    const adapter = new ProviderVerificationAdapter({}, {
      send: async () => outcome,
    } as unknown as VerificationDelivery);
    results.push(await adapter.sendVerification({ channel: 'email', recipient: 'x@y.z' }));
  }
  assert.deepEqual(results, [
    { success: true, messageId: 'mail-id' },
    { success: false, messageId: '' },
    { success: false, messageId: '' },
    { success: false, messageId: '' },
  ]);
});

// FEAT-COM-10 D5: callers honour `{ success }`. Forgot password, resend and OTP login are
// anti-enumeration routes, so a failed send keeps the public reply identical and is audited.
type Audit = { action: string; details?: Record<string, unknown> };

function deliveryFlows(send: () => Promise<{ success: boolean; messageId: string }>, known = true) {
  const audits: Audit[] = [];
  const sent: VerificationMessage[] = [];
  const user = {
    id: 'user-1',
    merchant_id: 'merchant-1',
    email: 'owner@example.test',
    phone: '0912345678',
    status: 'active',
    email_verified_at: new Date(),
    phone_verified_at: new Date(),
  };
  const prisma = {
    user: {
      findFirst: async ({ where }: { where: { status?: string } }) => {
        if (!known) return null;
        return where.status === 'pending_verification' ? { ...user, status: where.status } : user;
      },
    },
    passwordResetToken: { create: async () => ({}) },
    verificationToken: { create: async () => ({}) },
    auditLog: {
      create: async ({ data }: { data: { action: string; new_value?: Audit['details'] } }) => {
        audits.push({ action: data.action, details: data.new_value });
        return {};
      },
    },
  } as unknown as PrismaService;
  const auth = new AuthService(
    prisma,
    new RateLimitService(),
    {
      sendVerification: async (message: VerificationMessage) => {
        sent.push(message);
        return send();
      },
    },
    { FRONTEND_URL: 'https://console.example.test', AUTH_LOGIN_OTP_ENABLED: true } as AppConfig
  );
  return { auth, audits, sent };
}

const quietConsole = async <T>(fn: () => Promise<T>): Promise<T> => {
  const { log, error } = console;
  console.log = () => {};
  console.error = () => {};
  try {
    const reply = await fn();
    await nextTurn();
    return reply;
  } finally {
    console.log = log;
    console.error = error;
  }
};

for (const [route, action, request] of [
  [
    'forgot password',
    'AUTH_FORGOT_PASSWORD_DELIVERY_FAILED',
    (auth: AuthService) =>
      auth.forgotPassword({ identifier: 'owner@example.test' }, '192.0.2.1', 'c'),
  ],
  [
    'resend',
    'AUTH_RESEND_VERIFICATION',
    (auth: AuthService) =>
      auth.resendVerification({ identifier: '0912345678', channel: 'phone' }, '192.0.2.1', 'c'),
  ],
  [
    'OTP login',
    'AUTH_LOGIN_OTP_REQUESTED',
    (auth: AuthService) =>
      auth.requestLoginOtp({ identifier: 'owner@example.test' }, '192.0.2.1', 'c'),
  ],
] as const) {
  it(`${route} returns before delivery and audits the eventual result`, async () => {
    const provider = new EventEmitter();
    const started = once(provider, 'start');
    const receipt = once(provider, 'receipt');
    const { auth, audits } = deliveryFlows(async () => {
      provider.emit('start');
      await receipt;
      return { success: false, messageId: '' };
    });
    const reply = request(auth);
    const first = await Promise.race([reply.then(() => 'reply'), started.then(() => 'provider')]);
    assert.equal(audits.length, 0);
    await started;
    provider.emit('receipt');
    assert.equal(first, 'reply');
    await nextTurn();
    assert.equal(audits.length, 1);
    assert.equal(audits[0].action, action);
    assert.equal(audits[0].details?.delivered, false);
    const unknown = deliveryFlows(async () => ({ success: false, messageId: '' }), false);
    assert.deepEqual(await request(unknown.auth), await reply);
    await nextTurn();
    assert.deepEqual(unknown.sent, []);
  });
}

it('forgot password keeps the generic reply but audits a failed or thrown send', async () => {
  const replies = [];
  const actions = [];
  for (const send of [
    async () => ({ success: true, messageId: 'id' }),
    async () => ({ success: false, messageId: '' }),
    async () => {
      throw new Error('provider down');
    },
  ]) {
    const { auth, audits, sent } = deliveryFlows(send);
    const reply = await quietConsole(() =>
      auth.forgotPassword({ identifier: 'owner@example.test' }, '192.0.2.1', 'c')
    );
    replies.push(reply);
    actions.push(audits.at(-1));
    // #1398 reset link semantics: the web page strips ?token= after reading it.
    assert.match(
      String(sent[0]?.link),
      /^https:\/\/console\.example\.test\/reset-password\?token=/
    );
  }
  assert.deepEqual(replies[1], replies[0]);
  assert.deepEqual(replies[2], replies[0]);
  assert.deepEqual(
    actions.map((a) => [a?.action, a?.details?.delivered]),
    [
      ['AUTH_FORGOT_PASSWORD_TOKEN_ISSUED', true],
      ['AUTH_FORGOT_PASSWORD_DELIVERY_FAILED', false],
      ['AUTH_FORGOT_PASSWORD_DELIVERY_FAILED', false],
    ]
  );
});

it('resend verification keeps the SENT reply but audits whether the provider accepted it', async () => {
  const outcomes = [];
  for (const success of [true, false]) {
    const { auth, audits } = deliveryFlows(async () => ({ success, messageId: '' }));
    const reply = await quietConsole(() =>
      auth.resendVerification({ identifier: '0912345678', channel: 'phone' }, '192.0.2.1', 'c')
    );
    assert.equal(reply.data.status, 'SENT');
    outcomes.push(audits.find((a) => a.action === 'AUTH_RESEND_VERIFICATION')?.details);
  }
  assert.deepEqual(outcomes, [
    { channel: 'phone', delivered: true },
    { channel: 'phone', delivered: false },
  ]);
});

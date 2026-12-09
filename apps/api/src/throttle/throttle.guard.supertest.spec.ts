import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import { Controller, Get, Post, type INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { RateLimitService } from '../auth/rate-limit.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { RedisService } from '../redis/redis.service';
import { ThrottleGuard } from './throttle.guard';
import {
  DEFAULT_THROTTLE_POLICY,
  resolveThrottlePolicy,
  SkipThrottle,
  ThrottleBucket,
  THROTTLE_POLICY,
  type ThrottlePolicy,
} from './throttle.policy';

@Controller('api/v1/things')
class ThingsController {
  @Get('detail')
  detail() {
    return { ok: true };
  }
  @Get()
  @ThrottleBucket('list')
  list() {
    return { ok: true };
  }
  @Post('exports')
  @ThrottleBucket('export')
  exportIt() {
    return { ok: true };
  }
}

@Controller('auth')
@ThrottleBucket('auth')
class AuthLikeController {
  @Post('login')
  login() {
    return { ok: true };
  }
}

@Controller('health')
@SkipThrottle()
class HealthLikeController {
  @Get('ready')
  ready() {
    return { ok: true };
  }
}

@Controller('api/v1/carrier-webhooks')
@SkipThrottle()
class WebhookLikeController {
  @Post('acc')
  receive() {
    return { ok: true };
  }
}

// Small budgets so each rule is observable in a handful of requests.
const SMALL: ThrottlePolicy = {
  default: [
    { scope: 'ip', limit: 3, windowSeconds: 60 },
    { scope: 'user', limit: 3, windowSeconds: 60 },
    { scope: 'tenant', limit: 4, windowSeconds: 60 },
  ],
  buckets: {
    auth: [{ scope: 'ip', limit: 2, windowSeconds: 60 }],
    list: [{ scope: 'user', limit: 1, windowSeconds: 60 }],
    export: [{ scope: 'user', limit: 2, windowSeconds: 3600 }],
    admin: [{ scope: 'user', limit: 1, windowSeconds: 60 }],
  },
  failClosed: ['auth', 'export'],
  exportTenantDaily: { scope: 'tenant', limit: 2, windowSeconds: 86_400, offsetMs: 7 * 3600_000 },
};

async function createApp(limits: RateLimitService, policy: ThrottlePolicy = SMALL) {
  const moduleRef = await Test.createTestingModule({
    controllers: [
      ThingsController,
      AuthLikeController,
      HealthLikeController,
      WebhookLikeController,
    ],
    providers: [
      { provide: RateLimitService, useValue: limits },
      { provide: THROTTLE_POLICY, useValue: policy },
      { provide: APP_GUARD, useClass: ThrottleGuard },
    ],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  return app;
}

function bearer(userId: string, merchantId: string | null, role = 'OWNER') {
  const { token } = signAccessToken(
    { sub: userId, sid: `sid-${userId}`, mid: merchantId, role, st: 'active' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    600
  );
  return `Bearer ${token}`;
}

function assertRateLimited(res: request.Response) {
  assert.equal(res.status, 429, JSON.stringify(res.body));
  assert.equal(res.body.error.code, 'RATE_LIMITED');
  assert.equal(res.body.error.retryable, true);
  assert.ok(Number(res.headers['retry-after']) >= 1);
  assert.equal(JSON.stringify(res.body).includes('throttle:'), false, 'no internal key leaks');
}

describe('global throttle guard (P0-2)', () => {
  const limits = new RateLimitService();
  let app: INestApplication;
  before(async () => {
    app = await createApp(limits);
  });
  after(() => app.close());
  afterEach(() => limits.clear());
  const http = () => request(app.getHttpServer());

  it('keys authenticated requests on the user, then on the tenant', async () => {
    const a = bearer('user-a', 'shop-1');
    const b = bearer('user-b', 'shop-1');
    for (let i = 0; i < 3; i++)
      assert.equal((await http().get('/api/v1/things/detail').set('authorization', a)).status, 200);
    assertRateLimited(
      await http()
        .get('/api/v1/things/detail')
        .set('authorization', a.replace('Bearer ', 'Bearer   '))
    );
    // Same IP, other user: its own user budget, but the shop has 4 per window.
    assert.equal((await http().get('/api/v1/things/detail').set('authorization', b)).status, 200);
    assertRateLimited(
      await http()
        .get('/api/v1/things/detail')
        .set('authorization', b.replace('Bearer ', 'Bearer   '))
    );
    // Another shop is unaffected.
    const c = bearer('user-c', 'shop-2');
    assert.equal((await http().get('/api/v1/things/detail').set('authorization', c)).status, 200);
  });

  it('keys anonymous requests on the client IP', async () => {
    for (let i = 0; i < 3; i++) {
      assert.equal(
        (await http().get('/api/v1/things/detail').set('x-real-ip', '198.51.100.1')).status,
        200
      );
    }
    assertRateLimited(await http().get('/api/v1/things/detail').set('x-real-ip', '198.51.100.1'));
    assert.equal(
      (await http().get('/api/v1/things/detail').set('x-real-ip', '198.51.100.2')).status,
      200
    );
  });

  it('treats a forged token as anonymous', async () => {
    const forged = bearer('user-a', 'shop-1').slice(0, -4) + 'AAAA';
    for (let i = 0; i < 3; i++) {
      await http()
        .get('/api/v1/things/detail')
        .set('authorization', forged)
        .set('x-real-ip', '198.51.100.3');
    }
    assertRateLimited(
      await http()
        .get('/api/v1/things/detail')
        .set('authorization', forged)
        .set('x-real-ip', '198.51.100.3')
    );
  });

  it('applies the stricter list budget on top of the default', async () => {
    const a = bearer('user-l', 'shop-3');
    assert.equal((await http().get('/api/v1/things').set('authorization', a)).status, 200);
    assertRateLimited(await http().get('/api/v1/things').set('authorization', a));
    assert.equal((await http().get('/api/v1/things/detail').set('authorization', a)).status, 200);
  });

  it('limits export creation per user per hour; the shop quota is not counted at the guard', async () => {
    const shop = 'shop-export';
    for (const user of ['e1', 'e1']) {
      const res = await http()
        .post('/api/v1/things/exports')
        .set('authorization', bearer(user, shop));
      assert.equal(res.status, 201);
    }
    const denied = await http()
      .post('/api/v1/things/exports')
      .set('authorization', bearer('e1', shop));
    assertRateLimited(denied);
    assert.ok(Number(denied.headers['retry-after']) <= 3600, 'within the hourly window');
    // Other members of the shop are not blocked by the guard (shop quota is in ExportsService).
    for (const user of ['e2', 'e3']) {
      const res = await http()
        .post('/api/v1/things/exports')
        .set('authorization', bearer(user, shop));
      assert.equal(res.status, 201);
    }
  });

  it('limits auth routes per IP', async () => {
    for (let i = 0; i < 2; i++)
      assert.equal((await http().post('/auth/login').set('x-real-ip', '198.51.100.9')).status, 201);
    assertRateLimited(await http().post('/auth/login').set('x-real-ip', '198.51.100.9'));
  });

  it('applies the auth per-IP budget to signed-in callers too (review P2-1)', async () => {
    const ip = '198.51.100.19';
    const send = (user: string) =>
      http().post('/auth/login').set('x-real-ip', ip).set('authorization', bearer(user, 'shop-a'));
    assert.equal((await send('auth-1')).status, 201);
    assert.equal((await send('auth-2')).status, 201);
    assertRateLimited(await send('auth-3'));
  });

  it('keys IPv6 clients by /64 (review P2-3)', async () => {
    for (let i = 1; i <= 3; i++) {
      const res = await http().get('/api/v1/things/detail').set('x-real-ip', `2001:db8:1:2::${i}`);
      assert.equal(res.status, 200);
    }
    assertRateLimited(
      await http().get('/api/v1/things/detail').set('x-real-ip', '2001:db8:1:2:ffff::9')
    );
    const other = await http().get('/api/v1/things/detail').set('x-real-ip', '2001:db8:1:3::1');
    assert.equal(other.status, 200);
  });

  it('exempts health probes and carrier webhooks', async () => {
    for (let i = 0; i < 10; i++) {
      assert.equal((await http().get('/health/ready')).status, 200);
      assert.equal((await http().post('/api/v1/carrier-webhooks/acc')).status, 201);
    }
  });
});

describe('global throttle with Redis down', () => {
  const broken = {
    getClient: () => ({
      status: 'end',
      options: { connectTimeout: 50 },
      connect: async () => {
        throw new Error('Fixture Redis unavailable');
      },
      disconnect() {},
    }),
  } as unknown as RedisService;
  let app: INestApplication;
  before(async () => {
    app = await createApp(new RateLimitService(broken));
  });
  after(() => app.close());

  it('fails closed for auth with 503 and Retry-After', async () => {
    const res = await request(app.getHttpServer()).post('/auth/login');
    assert.equal(res.status, 503);
    assert.equal(res.body.error.code, 'SERVICE_UNAVAILABLE');
    assert.equal(res.headers['retry-after'], '30');
  });

  it('fails closed for export creation', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/v1/things/exports')
      .set('authorization', bearer('e9', 'shop-9'));
    assert.equal(res.status, 503);
  });

  it('fails open for reads', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/things')
      .set('authorization', bearer('r1', 'shop-9'));
    assert.equal(res.status, 200);
  });
});

describe('dedicated public route limits', () => {
  for (const [method, limit] of [
    ['checkRecipientTrackingLimit', 120],
    ['checkRecipientActionLimit', 20],
    ['checkCarrierWebhookLimit', 120],
  ] as const) {
    it(`${method} shares a budget within each IPv6 /64`, async () => {
      const limits = new RateLimitService();
      for (let i = 0; i < limit; i++) {
        assert.equal((await limits[method]('2001:db8:1:2::1')).allowed, true);
      }
      assert.equal((await limits[method]('2001:db8:1:2::2')).allowed, false);
      assert.equal((await limits[method]('2001:db8:1:3::1')).allowed, true);
    });
  }
});

describe('Redis quota script wiring', () => {
  it('sends every bucket in one eval and reports the denying bucket TTL', async () => {
    const calls: unknown[][] = [];
    const client = {
      status: 'ready',
      options: {},
      eval: async (...args: unknown[]) => {
        calls.push(args);
        return calls.length === 1 ? [1, 0, 0] : [0, 2, 42_000];
      },
    };
    const limits = new RateLimitService({ getClient: () => client } as unknown as RedisService);
    const buckets = [
      { key: 'k1', limit: 3, ttlMs: 5000 },
      { key: 'k2', limit: 7, ttlMs: 9000 },
    ];
    assert.deepEqual(await limits.consumeQuota(buckets), { allowed: true });
    assert.deepEqual(calls[0].slice(1), [2, 'k1', 'k2', '3', '5000', '7', '9000']);
    assert.deepEqual(await limits.consumeQuota(buckets), {
      allowed: false,
      retryAfterSeconds: 42,
      key: 'k2',
    });
  });
});

describe('throttle budgets', () => {
  it('ships the documented production defaults', () => {
    const p = DEFAULT_THROTTLE_POLICY;
    assert.deepEqual(
      p.default.map((r) => [r.scope, r.limit, r.windowSeconds]),
      [
        ['ip', 300, 60],
        ['user', 120, 60],
        ['tenant', 600, 60],
      ]
    );
    assert.equal(p.buckets.list[0].limit, 60);
    assert.deepEqual(
      p.buckets.export.map((r) => [r.scope, r.limit, r.windowSeconds]),
      [['user', 10, 3600]]
    );
    assert.deepEqual(
      [p.exportTenantDaily.scope, p.exportTenantDaily.limit, p.exportTenantDaily.windowSeconds],
      ['tenant', 50, 86_400]
    );
    assert.deepEqual(p.failClosed, ['auth', 'export']);
    const testEnv = { NODE_ENV: 'test' } as NodeJS.ProcessEnv;
    assert.equal(resolveThrottlePolicy({ NODE_ENV: 'production' }, testEnv), p);
    assert.equal(resolveThrottlePolicy({ NODE_ENV: 'development' }, testEnv), p);
    assert.equal(resolveThrottlePolicy({ NODE_ENV: 'test' }, testEnv).default[1].limit, 120_000);
  });

  it('refuses the test multiplier when a production signal is present (review P2-6)', () => {
    const p = DEFAULT_THROTTLE_POLICY;
    assert.equal(
      resolveThrottlePolicy({ NODE_ENV: 'test' }, { NODE_ENV: 'production' } as NodeJS.ProcessEnv),
      p
    );
    assert.equal(
      resolveThrottlePolicy({ NODE_ENV: 'test', CARRIER_MODE: 'live' }, {} as NodeJS.ProcessEnv),
      p
    );
    assert.equal(
      resolveThrottlePolicy({ NODE_ENV: 'test' }, { CARRIER_MODE: 'live' } as NodeJS.ProcessEnv),
      p
    );
  });
});

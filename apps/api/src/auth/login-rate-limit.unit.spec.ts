import assert from 'node:assert/strict';
import { it } from 'node:test';
import type { AppConfig } from '@shipde/config';
import type { PrismaService } from '../prisma/prisma.service';
import type { RedisService } from '../redis/redis.service';
import { AuthService, CanonicalApiException } from './auth.service';
import { RateLimitService } from './rate-limit.service';

const ip = '192.0.2.4';
const identifier = 'login@example.test';
const correlation = '00000000-0000-4000-8000-000000000001';
const ipKey = `ratelimit:login:ip:${ip}`;
const failureKey = `ratelimit:login:fail:${identifier}`;
const otpIpKey = `ratelimit:login:otpreq:ip:${ip}`;
const cooldownKey = `ratelimit:login:otpreq:cooldown:${identifier}`;
const hourlyKey = `ratelimit:login:otpreq:id:${identifier}`;
const verifyKey = `ratelimit:otp:fail:${identifier}`;

// Each API instance gets a cold client and its own limiter. Only the synthetic counters are shared.
function replica(counts = new Map<string, number>(), cooldowns = new Map<string, number>()) {
  const reads: string[] = [];
  let connections = 0;
  let lookups = 0;
  const admitted = new Error('Reached the first database lookup');
  const lookup = () => {
    lookups++;
    throw admitted;
  };
  const redis = {
    status: 'wait',
    async connect() {
      connections++;
      this.status = 'connecting';
      await Promise.resolve();
      this.status = 'ready';
    },
    ttl(key: string) {
      reads.push(key);
      return cooldowns.get(key) ?? -2;
    },
    set(key: string, _value: string, _mode: string, seconds: number) {
      cooldowns.set(key, seconds);
    },
    // consumeAttemptKey's reserve-then-count script, evaluated atomically like Redis does.
    async eval(
      _lua: string,
      _keys: number,
      key: string,
      now: string,
      _from: string,
      limit: string
    ) {
      reads.push(key);
      await Promise.resolve();
      const count = counts.get(key) ?? 0;
      if (count >= Number(limit)) return [0, count, Number(now)];
      counts.set(key, count + 1);
      return [1, count + 1, Number(now)];
    },
    pipeline() {
      let countKey = '';
      let incrementKey = '';
      return {
        zremrangebyscore() {},
        zcard(key: string) {
          countKey = key;
        },
        zrange() {},
        zadd(key: string) {
          incrementKey = key;
        },
        expire() {},
        exec() {
          if (incrementKey) {
            counts.set(incrementKey, (counts.get(incrementKey) ?? 0) + 1);
            return [
              [null, 1],
              [null, 1],
            ];
          }
          reads.push(countKey);
          const count = counts.get(countKey) ?? 0;
          return [
            [null, 0],
            [null, count],
            [null, count ? ['fixture', String(Date.now())] : []],
          ];
        },
      };
    },
  };
  const limits = new RateLimitService({ getClient: () => redis } as unknown as RedisService);
  const config = { AUTH_LOGIN_OTP_ENABLED: true } as AppConfig;
  const auth = new AuthService(
    {
      user: { findFirst: lookup },
      verificationToken: { findFirst: lookup },
      auditLog: { create: async () => ({}) },
    } as unknown as PrismaService,
    limits,
    undefined,
    config
  );
  return {
    redis,
    counts,
    reads,
    admitted,
    config,
    connections: () => connections,
    lookups: () => lookups,
    password: () => auth.login({ identifier, password: 'fixture' }, ip, correlation),
    request: () => auth.requestLoginOtp({ identifier }, ip, correlation),
    verify: () => auth.verifyLoginOtp({ identifier, otp: '123456' }, ip, correlation),
  };
}

function rateLimited(error: unknown) {
  return (
    error instanceof CanonicalApiException &&
    error.getStatus() === 429 &&
    (error.getResponse() as { error: { code: string } }).error.code === 'RATE_LIMITED'
  );
}

it('reads and charges shared password counters on the first login', async () => {
  const first = replica(
    new Map([
      [ipKey, 2],
      [failureKey, 1],
    ])
  );
  await assert.rejects(first.password(), first.admitted);
  assert.deepEqual(first.reads, [ipKey, failureKey]);
  assert.equal(first.counts.get(ipKey), 3);
  assert.equal(first.connections(), 1);
});

it('enforces the shared identifier budget before a password lookup', async () => {
  const first = replica(new Map([[failureKey, 5]]));
  await assert.rejects(first.password(), rateLimited);
  assert.equal(first.lookups(), 0);
});

it('charges OTP request counters and enforces the cooldown on another cold replica', async () => {
  const counts = new Map([
    [otpIpKey, 3],
    [hourlyKey, 1],
  ]);
  const cooldowns = new Map<string, number>();
  const first = replica(counts, cooldowns);
  await assert.rejects(first.request(), first.admitted);
  assert.deepEqual(first.reads, [otpIpKey, cooldownKey, hourlyKey]);
  assert.equal(counts.get(otpIpKey), 4);
  assert.equal(counts.get(hourlyKey), 2);
  assert.equal(cooldowns.get(cooldownKey), 60);

  const second = replica(counts, cooldowns);
  await assert.rejects(second.request(), rateLimited);
  assert.deepEqual(second.reads, [otpIpKey, cooldownKey]);
  assert.equal(second.lookups(), 0);
});

it('consults the shared verification budget on a first OTP verification', async () => {
  const first = replica(new Map([[verifyKey, 5]]));
  await assert.rejects(first.verify(), rateLimited);
  assert.deepEqual(first.reads, [verifyKey]);
  assert.equal(first.lookups(), 0);
});

it('shares one readiness attempt between password and OTP gates', async () => {
  const first = replica(
    new Map([
      [ipKey, 10],
      [verifyKey, 5],
    ])
  );
  await Promise.all([
    assert.rejects(first.password(), rateLimited),
    assert.rejects(first.verify(), rateLimited),
  ]);
  assert.equal(first.connections(), 1);
  assert.equal(first.lookups(), 0);
});

it('retains the local OTP cooldown during an outage and reconnects on a later request', async () => {
  const first = replica();
  const connect = first.redis.connect.bind(first.redis);
  let attempts = 0;
  first.redis.connect = async () => {
    attempts++;
    first.redis.status = 'end';
    throw new Error('Fixture connection unavailable');
  };
  await assert.rejects(first.request(), first.admitted);
  await assert.rejects(first.request(), rateLimited);
  assert.equal(attempts, 2);
  assert.deepEqual(first.reads, []);
  first.redis.connect = connect;
  await assert.rejects(first.verify(), first.admitted);
  assert.deepEqual(first.reads, [verifyKey]);
});

it('checks the OTP feature gate before opening a connection', async () => {
  const first = replica();
  first.config.AUTH_LOGIN_OTP_ENABLED = false;
  for (const call of [first.request, first.verify]) {
    await assert.rejects(
      call(),
      (error) => error instanceof CanonicalApiException && error.getStatus() === 403
    );
  }
  assert.equal(first.connections(), 0);
  assert.equal(first.lookups(), 0);
});

it('reserves the login IP slot atomically, so a parallel burst cannot overshoot', async () => {
  const first = replica(new Map([[ipKey, 8]]));
  const results = await Promise.allSettled(Array.from({ length: 6 }, () => first.password()));
  const admitted = results.filter(
    (r) => r.status === 'rejected' && r.reason === first.admitted
  ).length;
  assert.equal(admitted, 2);
  assert.equal(first.lookups(), 2);
  assert.equal(first.counts.get(ipKey), 10);
});

it('fails closed for password login when Redis is configured but unusable', async () => {
  const first = replica();
  first.redis.connect = async () => {
    first.redis.status = 'end';
    throw new Error('Fixture connection unavailable');
  };
  await assert.rejects(first.password(), rateLimited);
  assert.equal(first.lookups(), 0);
});

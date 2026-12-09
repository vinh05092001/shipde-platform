import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { RateLimitService } from '../auth/rate-limit.service';
import { applyBodyParsers } from '../body-parsers';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { APP_CONFIG } from '../config.token';
import { CorrelationMiddleware } from '../correlation/correlation.middleware';
import { PrismaService } from '../prisma/prisma.service';
import { CarrierWebhooksModule } from './carrier-webhooks.module';
import { CarrierWebhooksService } from './carrier-webhooks.service';
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, sign } from './webhook-signature';

const ROUTE = '/api/v1/carrier-webhooks';
const WEBHOOK_LIMIT_PER_MINUTE = 120;

async function createIsolatedWebhookApp(opts: {
  trustProxy: number;
  limits: RateLimitService;
  prisma?: unknown;
  vault?: CarrierVault;
}) {
  const vault = opts.vault ?? new CarrierVault(randomBytes(32));
  const moduleRef = await Test.createTestingModule({ imports: [CarrierWebhooksModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({})
    .overrideProvider(PrismaService)
    .useValue(opts.prisma ?? {})
    .overrideProvider(CarrierVault)
    .useValue(vault)
    .overrideProvider(RateLimitService)
    .useValue(opts.limits)
    .compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  app.set('trust proxy', opts.trustProxy);
  applyBodyParsers(app, 5 * 1024 * 1024);
  const correlation = new CorrelationMiddleware();
  app.use(correlation.use.bind(correlation));
  await app.init();
  return { app, webhooks: app.get(CarrierWebhooksService), vault };
}

function sendUnsigned(
  app: NestExpressApplication,
  accountId: string,
  body = '{"status":"in_transit"}',
  headers: Record<string, string> = {}
) {
  const req = request(app.getHttpServer())
    .post(`${ROUTE}/${accountId}`)
    .set('Content-Type', 'application/json')
    .set('x-correlation-id', randomUUID());
  for (const [name, value] of Object.entries(headers)) req.set(name, value);
  return req.send(body);
}

test('AC-TRK-01-08 per-client-IP quota across account IDs blocks before ingest, isolates other IPs, and preserves raw parser below quota', async (t) => {
  const limits = new RateLimitService();
  const { app, webhooks } = await createIsolatedWebhookApp({ trustProxy: 1, limits });
  t.after(async () => {
    await app.close();
  });

  const realIngest = webhooks.ingest.bind(webhooks);
  let ingestCalls = 0;
  t.mock.method(
    webhooks,
    'ingest',
    (accountId: string, headers: Record<string, string | string[] | undefined>, raw: Buffer) => {
      ingestCalls += 1;
      return realIngest(accountId, headers, raw);
    }
  );

  const accountA = randomUUID();
  const accountB = randomUUID();
  const accountC = randomUUID();
  const floodIp = '203.0.113.10';
  const otherIp = '203.0.113.11';
  const parserIp = '203.0.113.12';
  const marker = `raw-payload-${randomUUID()}`;

  // 120 unsigned requests from one client IP across multiple account IDs preserve 401 semantics.
  for (let i = 0; i < WEBHOOK_LIMIT_PER_MINUTE; i += 1) {
    const targetAccount = i % 2 === 0 ? accountA : accountB;
    const res = await sendUnsigned(app, targetAccount, `{"seq":${i}}`, {
      'x-forwarded-for': floodIp,
    });
    assert.equal(res.status, 401, `expected 401 on request #${i + 1}, got ${res.status}`);
    assert.equal(res.body.error.code, 'WEBHOOK_SIGNATURE_INVALID');
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  }
  assert.equal(ingestCalls, WEBHOOK_LIMIT_PER_MINUTE);

  // Request #121 from the same IP to a different account ID is rejected before signature or DB work.
  const logLines: string[] = [];
  t.mock.method(console, 'error', (...args: unknown[]) => void logLines.push(args.join(' ')));
  t.mock.method(console, 'warn', (...args: unknown[]) => void logLines.push(args.join(' ')));
  const limited = await sendUnsigned(app, accountC, `{"marker":"${marker}"}`, {
    'x-forwarded-for': floodIp,
  });
  assert.equal(limited.status, 429, JSON.stringify(limited.body));
  assert.equal(limited.body.error.code, 'RATE_LIMITED');
  assert.equal(limited.body.error.retryable, true);
  assert.ok(Number(limited.headers['retry-after']) >= 1, 'Retry-After header must be >= 1');
  assert.equal(limited.headers['cache-control'], 'private, no-store');
  assert.equal(limited.body.meta.correlation_id, limited.headers['x-correlation-id']);
  assert.equal(limited.body.data, undefined);
  assert.equal(ingestCalls, WEBHOOK_LIMIT_PER_MINUTE, 'limited request must never invoke ingest');
  const serialized = JSON.stringify(limited.body);
  assert.ok(!serialized.includes(accountC), 'error body must not echo account ID');
  assert.ok(!serialized.includes(marker), 'error body must not echo raw payload');
  assert.ok(!serialized.includes(floodIp), 'error body must not echo client IP');
  const logged = logLines.join('\n');
  assert.ok(!logged.includes(accountC), 'logs must not echo account ID');
  assert.ok(!logged.includes(marker), 'logs must not echo raw payload');

  // A different client IP has an independent quota and still reaches unsigned 401 handling.
  const independent = await sendUnsigned(app, accountA, '{"status":"delivering"}', {
    'x-forwarded-for': otherIp,
  });
  assert.equal(independent.status, 401, JSON.stringify(independent.body));
  assert.equal(independent.body.error.code, 'WEBHOOK_SIGNATURE_INVALID');
  assert.equal(ingestCalls, WEBHOOK_LIMIT_PER_MINUTE + 1);

  // Below quota, existing bounded raw parser checks remain intact.
  const oversized = await sendUnsigned(app, accountA, ' '.repeat(64 * 1024 + 1), {
    'x-forwarded-for': parserIp,
  });
  assert.equal(oversized.status, 413);
  assert.equal(oversized.body.error.code, 'PAYLOAD_TOO_LARGE');

  const wrongType = await request(app.getHttpServer())
    .post(`${ROUTE}/${accountA}`)
    .set('Content-Type', 'text/plain')
    .set('x-forwarded-for', parserIp)
    .send('{"a":1}');
  assert.equal(wrongType.status, 400);
  assert.equal(wrongType.body.error.code, 'VALIDATION_ERROR');

  const encoded = await sendUnsigned(app, accountA, '{"a":1}', {
    'x-forwarded-for': parserIp,
    'Content-Encoding': 'gzip',
  });
  assert.equal(encoded.status, 400);
  assert.equal(encoded.body.error.code, 'VALIDATION_ERROR');
  assert.equal(ingestCalls, WEBHOOK_LIMIT_PER_MINUTE + 1);
});

test('AC-TRK-01-08 with trust proxy disabled, spoofed X-Forwarded-For does not bypass socket IP quota', async (t) => {
  const limits = new RateLimitService();
  const { app, webhooks } = await createIsolatedWebhookApp({ trustProxy: 0, limits });
  t.after(async () => {
    await app.close();
  });

  const realIngest = webhooks.ingest.bind(webhooks);
  let ingestCalls = 0;
  t.mock.method(
    webhooks,
    'ingest',
    (accountId: string, headers: Record<string, string | string[] | undefined>, raw: Buffer) => {
      ingestCalls += 1;
      return realIngest(accountId, headers, raw);
    }
  );

  for (let i = 0; i < WEBHOOK_LIMIT_PER_MINUTE; i += 1) {
    const res = await sendUnsigned(app, randomUUID(), '{"status":"picked"}', {
      'x-forwarded-for': `198.51.100.${(i % 250) + 1}`,
    });
    assert.equal(res.status, 401);
  }
  assert.equal(ingestCalls, WEBHOOK_LIMIT_PER_MINUTE);

  const blocked = await sendUnsigned(app, randomUUID(), '{"status":"picked"}', {
    'x-forwarded-for': '198.51.100.254',
  });
  assert.equal(blocked.status, 429, JSON.stringify(blocked.body));
  assert.equal(blocked.body.error.code, 'RATE_LIMITED');
  assert.ok(Number(blocked.headers['retry-after']) >= 1);
  assert.equal(ingestCalls, WEBHOOK_LIMIT_PER_MINUTE);
});

test('AC-TRK-01-08 atomic Redis Lua path uses IP-only key without account/raw data and fails closed when Redis is unusable', async (t) => {
  const evalCalls: unknown[][] = [];
  let allowNext = true;
  const fakeRedis = {
    status: 'ready',
    eval: async (...args: unknown[]) => {
      evalCalls.push(args);
      const now = Number(args[3]);
      return allowNext ? [1, 1, now] : [0, WEBHOOK_LIMIT_PER_MINUTE, now];
    },
  };

  const redisLimits = new RateLimitService({ getClient: () => fakeRedis } as never);
  const { app, webhooks } = await createIsolatedWebhookApp({ trustProxy: 1, limits: redisLimits });
  t.after(async () => {
    await app.close();
  });

  const ingestSpy = t.mock.method(webhooks, 'ingest');
  const accountId = randomUUID();
  const rawMarker = `raw-secret-${randomUUID()}`;
  const clientIp = '203.0.113.77';

  const below = await sendUnsigned(app, accountId, `{"marker":"${rawMarker}"}`, {
    'x-forwarded-for': clientIp,
  });
  assert.equal(below.status, 401);
  assert.equal(evalCalls.length, 1);
  const [, numKeys, key, , , limitArg, windowArg] = evalCalls[0];
  assert.equal(numKeys, 1);
  assert.equal(key, `ratelimit:carrier:webhook:ip:${clientIp}`);
  assert.equal(limitArg, '120');
  assert.equal(windowArg, '60');
  const serializedArgs = JSON.stringify(evalCalls[0]);
  assert.ok(!serializedArgs.includes(accountId), 'limiter key/args must not contain account ID');
  assert.ok(!serializedArgs.includes(rawMarker), 'limiter key/args must not contain raw payload');
  assert.equal(ingestSpy.mock.callCount(), 1);

  allowNext = false;
  const denied = await sendUnsigned(app, randomUUID(), '{"status":"delivered"}', {
    'x-forwarded-for': clientIp,
  });
  assert.equal(denied.status, 429);
  assert.equal(denied.body.error.code, 'RATE_LIMITED');
  assert.ok(Number(denied.headers['retry-after']) >= 1);
  assert.equal(ingestSpy.mock.callCount(), 1, 'denied request must not call ingest');

  // Unusable Redis client fails closed with 429 and never invokes ingest.
  for (const brokenRedis of [{ getClient: () => null }, { getClient: () => ({ status: 'end' }) }]) {
    const brokenLimits = new RateLimitService(brokenRedis as never);
    const broken = await createIsolatedWebhookApp({ trustProxy: 1, limits: brokenLimits });
    try {
      const brokenIngest = t.mock.method(broken.webhooks, 'ingest');
      const res = await sendUnsigned(broken.app, randomUUID(), '{"status":"delivered"}', {
        'x-forwarded-for': '203.0.113.88',
      });
      assert.equal(res.status, 429);
      assert.equal(res.body.error.code, 'RATE_LIMITED');
      assert.equal(res.headers['retry-after'], '60');
      assert.equal(brokenIngest.mock.callCount(), 0);
    } finally {
      await broken.app.close();
    }
  }
});

test('AC-TRK-01-08 signed delivery semantics remain 202 ACCEPTED below quota and stop at 429 once exhausted', async (t) => {
  const accountId = randomUUID();
  const merchantId = randomUUID();
  const vault = new CarrierVault(randomBytes(32));
  const stored = new Map<string, { id: string; body_sha256: string; received_at: Date }>();
  const fakePrisma = {
    carrierAccount: {
      findUnique: async () => ({ id: accountId, merchant_id: merchantId, status: 'ACTIVE' }),
    },
    carrierWebhookEvent: {
      findUnique: async ({
        where,
      }: {
        where: { carrier_account_id_dedupe_key: { dedupe_key: string } };
      }) => stored.get(where.carrier_account_id_dedupe_key.dedupe_key) ?? null,
      create: async ({ data }: { data: { dedupe_key: string; body_sha256: string } }) => {
        const row = { id: randomUUID(), body_sha256: data.body_sha256, received_at: new Date() };
        stored.set(data.dedupe_key, row);
        return row;
      },
    },
  };

  const limits = new RateLimitService();
  const { app, webhooks } = await createIsolatedWebhookApp({
    trustProxy: 1,
    limits,
    prisma: fakePrisma,
    vault,
  });
  t.after(async () => {
    await app.close();
  });

  const ip = '203.0.113.99';
  const raw = '{"order_code":"GHN-SIGNED","status":"delivering"}';
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = `v1=${sign(vault.webhookSecret(accountId), ts, null, Buffer.from(raw, 'utf8'))}`;

  const accepted = await request(app.getHttpServer())
    .post(`${ROUTE}/${accountId}`)
    .set('Content-Type', 'application/json')
    .set(TIMESTAMP_HEADER, ts)
    .set(SIGNATURE_HEADER, sig)
    .set('x-forwarded-for', ip)
    .set('x-correlation-id', randomUUID())
    .send(raw);
  assert.equal(accepted.status, 202, JSON.stringify(accepted.body));
  assert.equal(accepted.body.data.status, 'ACCEPTED');
  assert.equal(accepted.headers['cache-control'], 'private, no-store');

  // Consume remaining 119 slots from the same IP with unsigned requests.
  for (let i = 1; i < WEBHOOK_LIMIT_PER_MINUTE; i += 1) {
    const res = await sendUnsigned(app, randomUUID(), `{"seq":${i}}`, { 'x-forwarded-for': ip });
    assert.equal(res.status, 401);
  }

  // Next validly signed request from the same IP is rate limited before ingest.
  const ingestSpy = t.mock.method(webhooks, 'ingest');
  const blockedSigned = await request(app.getHttpServer())
    .post(`${ROUTE}/${accountId}`)
    .set('Content-Type', 'application/json')
    .set(TIMESTAMP_HEADER, ts)
    .set(SIGNATURE_HEADER, sig)
    .set('x-forwarded-for', ip)
    .set('x-correlation-id', randomUUID())
    .send(raw);
  assert.equal(blockedSigned.status, 429, JSON.stringify(blockedSigned.body));
  assert.equal(blockedSigned.body.error.code, 'RATE_LIMITED');
  assert.ok(Number(blockedSigned.headers['retry-after']) >= 1);
  assert.equal(ingestSpy.mock.callCount(), 0);
});

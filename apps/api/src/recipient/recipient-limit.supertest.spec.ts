import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { RateLimitService } from '../auth/rate-limit.service';
import type { RecipientLinkService } from './recipient-link.service';

const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let limits: RateLimitService;
let links: RecipientLinkService;
/** A well-formed token no link holds: the lookup would answer 404. */
const token = randomBytes(32).toString('base64url');
const path = `/api/v1/recipient-tracking/${token}`;

before(async () => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'
  // (CI copies .env.example and does not export DATABASE_URL). Never on CI=1 alone; else fail fast.
  const url =
    previousUrl?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (!url || !parsed || !/^postgres(?:ql)?:$/.test(parsed.protocol) || !parsed.hostname)
    throw new Error(
      '[FAIL_CLOSED] Recipient rate limit Supertests require a PostgreSQL DATABASE_URL.'
    );
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { RateLimitService } = await import('../auth/rate-limit.service.js');
  const { RecipientLinkService } = await import('./recipient-link.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  limits = app.get(RateLimitService, { strict: false });
  links = app.get(RecipientLinkService, { strict: false });
});

after(async () => {
  await app?.close();
  if (previousUrl === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = previousUrl;
});

test('SECURITY-NFR each public read consumes the per-IP limit before the lookup', async (t) => {
  const order: string[] = [];
  const check = limits.checkRecipientTrackingLimit.bind(limits);
  const read = links.read.bind(links);
  t.mock.method(limits, 'checkRecipientTrackingLimit', (ip: string) => {
    order.push('limit');
    return check(ip);
  });
  t.mock.method(links, 'read', (value: unknown) => {
    order.push('lookup');
    return read(value);
  });
  const res = await request(app.getHttpServer()).get(path);
  assert.equal(res.status, 404);
  assert.deepEqual(order, ['limit', 'lookup']);
});

test('SECURITY-NFR an exhausted limit is a canonical 429 with Retry-After and no lookup', async (t) => {
  t.mock.method(limits, 'checkRecipientTrackingLimit', async () => ({
    allowed: false,
    retryAfterSeconds: 42,
  }));
  const lookup = t.mock.method(links, 'read');
  const correlation = randomUUID();
  const res = await request(app.getHttpServer()).get(path).set('x-correlation-id', correlation);
  assert.equal(res.status, 429);
  assert.equal(res.body.error.code, 'RATE_LIMITED');
  assert.equal(res.headers['retry-after'], '42');
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(lookup.mock.callCount(), 0);
});

test('AC-RECIP-01-04 a HEAD request with a body is refused like GET, before any lookup', async (t) => {
  const lookup = t.mock.method(links, 'read');
  const res = await request(app.getHttpServer())
    .head(path)
    .set('Content-Type', 'application/json')
    .set('Content-Length', '2')
    .send('{}');
  assert.equal(res.status, 400);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(lookup.mock.callCount(), 0);
});

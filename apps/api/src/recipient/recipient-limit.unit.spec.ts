import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { RateLimitService } from '../auth/rate-limit.service';
import { applyBodyParsers } from '../body-parsers';
import { RecipientTrackingController } from './recipient-link.controller';
import { newToken } from './recipient-view';

const TOKEN = newToken();
const READ = `/api/v1/recipient-tracking/${TOKEN}`;

/** The recipient body guard as `applyBodyParsers` registers it. */
function bodyGuard() {
  const all: unknown[][] = [];
  const app = {
    set: () => undefined,
    use: (...args: unknown[]) => void all.push(args),
    useBodyParser: () => undefined,
  };
  applyBodyParsers(app as never, 1024);
  const guard = all.find((args) => (args[0] as { name?: string }).name === 'recipientBodyGuard');
  assert.ok(guard);
  return (method: string, url: string, headers: Record<string, string> = {}) => {
    let status = 0;
    let next = false;
    const res = { writeHead: (s: number) => void (status = s), end: () => undefined };
    const req = { method, url, headers, resume: () => undefined };
    (guard[0] as (q: unknown, s: unknown, n: () => void) => void)(req, res, () => (next = true));
    return { status, next };
  };
}

test('AC-RECIP-01-04 Express serves HEAD with the GET handler, so a HEAD body is the same 400', () => {
  const run = bodyGuard();
  assert.equal(run('HEAD', READ, { 'content-length': '2' }).status, 400);
  assert.equal(run('HEAD', READ, { 'transfer-encoding': 'chunked' }).status, 400);
  assert.equal(run('HEAD', READ).next, true);
  assert.equal(
    run('HEAD', '/api/v1/shipments/x/recipient-links', { 'content-length': '2' }).next,
    true
  );
});

/** A controller over a stub service that records whether the token lookup ran. */
function controller(limits: RateLimitService) {
  const reads: unknown[] = [];
  const links = {
    read: async (token: unknown) => {
      reads.push(token);
      return { view: {}, evaluated_at: new Date(0).toISOString() };
    },
  };
  const ctrl = new RecipientTrackingController(links as never, limits);
  const res = {
    statusCode: 0,
    status(s: number) {
      this.statusCode = s;
      return this;
    },
    setHeader() {
      return this;
    },
    end: () => undefined,
  };
  const req = { ip: '203.0.113.7', headers: {}, correlationId: undefined };
  return { read: () => ctrl.read(req as never, res as never, TOKEN), reads, res };
}

test('SECURITY-NFR the public route is rate limited per IP before any token lookup', async () => {
  const limits = new RateLimitService();
  const c = controller(limits);
  for (let i = 0; i < 120; i++) await c.read();
  assert.equal(c.reads.length, 120);
  assert.equal(c.res.statusCode, 200);
  let denied: unknown;
  try {
    await c.read();
  } catch (err) {
    denied = err;
  }
  assert.ok(denied instanceof CanonicalApiException);
  assert.equal(denied.getStatus(), 429);
  assert.equal(denied.code, 'RATE_LIMITED');
  assert.ok((denied.retryAfterSeconds ?? 0) >= 1);
  assert.equal(c.reads.length, 120, 'the 121st request never reaches the lookup');
});

test('SECURITY-NFR an unusable rate limit store fails closed with 429, not a lookup', async () => {
  const limits = new RateLimitService({ getClient: () => null } as never);
  const c = controller(limits);
  await assert.rejects(
    c.read(),
    (err) => err instanceof CanonicalApiException && err.getStatus() === 429
  );
  assert.equal(c.reads.length, 0);
});

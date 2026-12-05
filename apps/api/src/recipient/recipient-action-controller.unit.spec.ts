import 'reflect-metadata';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { RateLimitService } from '../auth/rate-limit.service';
import { registerRecipientActionParser } from './recipient-action-parser';
import { RecipientActionController } from './recipient-action.controller';
import { newToken } from './recipient-view';

const TOKEN = newToken();
const KEY = '4b4b4b4b-4b4b-4b4b-8b4b-4b4b4b4b4b4b';
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const NOTE = { type: 'DELIVERY_INSTRUCTIONS', instructions: 'Để ở bảo vệ' };
const JSON_TYPE = { 'content-type': 'application/json' };

/** Runs the strict reader on one request: what it wrote, whether it passed on, what it recorded. */
async function parse(headers: Record<string, string>, body: string) {
  let fn: (req: unknown, res: unknown, next: () => void) => void = () => undefined;
  registerRecipientActionParser({ use: (f: typeof fn) => void (fn = f) });
  const url = `/api/v1/recipient-tracking/${TOKEN}/actions`;
  const req = Object.assign(new PassThrough(), { method: 'POST', url, headers: { ...headers } });
  let status = 0;
  let passed = false;
  const done = new Promise<void>((resolve) => {
    const res = { writeHead: (s: number) => void (status = s), end: () => resolve() };
    fn(req, res, () => {
      passed = true;
      resolve();
    });
  });
  req.end(body);
  await done;
  const r = req as unknown as Record<string, unknown> & { headers: Record<string, string> };
  return { status, passed, body: r.body, problem: r.recipientBodyProblem, headers: r.headers };
}

test('D5 the reader writes no answer for a bad body; it records the problem and passes on', async () => {
  const ok = await parse(JSON_TYPE, JSON.stringify(NOTE));
  assert.deepEqual([ok.status, ok.passed, ok.body, ok.problem], [0, true, NOTE, undefined]);
  for (const [headers, body, problem] of [
    [JSON_TYPE, '{"type":"RESCHEDULE","type":"X"}', 'invalid_json'],
    [{ 'content-type': 'text/plain' }, JSON.stringify(NOTE), 'invalid_json'],
    [JSON_TYPE, '', 'invalid_json'],
    [JSON_TYPE, 'x'.repeat(5000), 'too_large'],
    [{ ...JSON_TYPE, 'content-length': '5000' }, '', 'too_large'],
  ] as const) {
    const out = await parse(headers, body);
    assert.deepEqual(
      [out.status, out.passed, out.body, out.problem],
      [0, true, undefined, problem]
    );
    // The global JSON parser sees no body to read.
    assert.equal(out.headers['content-length'], undefined);
  }
});

/** The controller over a stub service, as the error filter would see the request. */
function controller(limits = new RateLimitService()) {
  const submitted: unknown[][] = [];
  const service = {
    submit: async (...args: unknown[]) => {
      submitted.push(args);
      return { replayed: false, data: { action_id: 'a' } };
    },
  };
  const ctrl = new RecipientActionController(service as never, limits);
  const run = async (extra: Record<string, unknown> = {}) => {
    const sent: { status: number; headers: Record<string, string>; body?: string } = {
      status: 0,
      headers: {},
    };
    const res = {
      status(s: number) {
        sent.status = s;
        return this;
      },
      setHeader(name: string, value: string) {
        sent.headers[name.toLowerCase()] = value;
        return this;
      },
      end: (b: string) => void (sent.body = b),
    };
    const req: Record<string, unknown> = {
      ip: '203.0.113.9',
      headers: { 'idempotency-key': KEY },
      body: NOTE,
      ...extra,
    };
    try {
      await ctrl.create(req as never, res as never, TOKEN);
      return { sent, req, error: undefined };
    } catch (error) {
      return { sent, req, error: error as CanonicalApiException };
    }
  };
  return { run, submitted };
}

test('D5 every malformed body consumes an IP slot: the 21st in ten minutes is a 429', async () => {
  const c = controller();
  for (let i = 0; i < 20; i++) {
    const { error } = await c.run({ body: undefined, recipientBodyProblem: 'invalid_json' });
    assert.ok(error instanceof CanonicalApiException);
    assert.equal(`${error.getStatus()} ${error.code}`, '400 VALIDATION_ERROR');
  }
  const { error } = await c.run({ body: undefined, recipientBodyProblem: 'too_large' });
  assert.equal(`${error?.getStatus()} ${error?.code}`, '429 RATE_LIMITED');
  assert.equal(c.submitted.length, 0);
  const big = await controller().run({ recipientBodyProblem: 'too_large' });
  assert.equal(`${big.error?.getStatus()} ${big.error?.code}`, '413 PAYLOAD_TOO_LARGE');
});

test('D8 the client correlation id is never echoed nor passed to the audit; a fresh UUID is', async () => {
  const c = controller();
  // The middleware keeps a UUID-shaped client id (here the Idempotency-Key) and echoes any header.
  for (const client of [KEY, TOKEN]) {
    const { sent, req } = await c.run({
      correlationId: client,
      headers: { 'idempotency-key': KEY, 'x-correlation-id': client },
    });
    const meta = (JSON.parse(sent.body ?? '{}') as { meta: { correlation_id: string } }).meta;
    assert.equal(sent.status, 201);
    assert.match(meta.correlation_id, UUID);
    assert.notEqual(meta.correlation_id, client);
    assert.equal(sent.headers['x-correlation-id'], meta.correlation_id);
    assert.equal(req.correlationId, meta.correlation_id, 'the error filter answers with it too');
    assert.equal(c.submitted.at(-1)?.[3], meta.correlation_id);
  }
  const failed = await c.run({ correlationId: TOKEN, recipientBodyProblem: 'invalid_json' });
  assert.notEqual(failed.req.correlationId, TOKEN);
  assert.doesNotMatch(JSON.stringify(failed.sent.headers), new RegExp(TOKEN));
});

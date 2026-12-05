import 'reflect-metadata';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { ExpressAdapter } from '@nestjs/platform-express';
import request from 'supertest';
import { CanonicalApiException } from '../auth/auth.service';
import { applyBodyParsers } from '../body-parsers';
import { registerClaimSubmitHttp, type SubmitBodyError } from './claim-submission-http';
import { ClaimSubmissionsController } from './claim-submissions.controller';

const CLAIM = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const PATH = `/api/v1/claims/${CLAIM}/submit`;
const BIG = `{"confirm":true${' '.repeat(2000)}}`;

type Middleware = (req: unknown, res: unknown, next: () => void) => void;
type Outcome = { answered: boolean; body?: unknown; error?: SubmitBodyError; consumed?: boolean };

/** Runs both registered middlewares on a POST carrying `body`; resolves when one answers or passes. */
function post(body: string, headers: Record<string, string>): Promise<Outcome> {
  return new Promise((done) => {
    const req = Object.assign(new PassThrough(), {
      method: 'POST',
      url: PATH,
      headers,
      body: undefined as unknown,
      _body: false,
      claimSubmitBodyError: undefined as SubmitBodyError | undefined,
    });
    const res = {
      writeHead: () => undefined,
      end: () => done({ answered: true }),
    };
    const chain: Middleware[] = [];
    registerClaimSubmitHttp({ use: (fn: Middleware) => chain.push(fn) });
    chain[0](req, res, () =>
      chain[1](req, res, () =>
        done({
          answered: false,
          body: req.body,
          error: req.claimSubmitBodyError,
          consumed: req._body,
        })
      )
    );
    req.end(body);
  });
}

async function failure(run: Promise<unknown>): Promise<{ status: number; error: any }> {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return { status: err.getStatus(), error: (err.getResponse() as { error: unknown }).error };
  }
  return assert.fail('expected a canonical error');
}

describe('FEAT-CLM-03 D1 a refused body is answered only after 401/403', () => {
  it('AC-CLM-03-05 the body reader records a refused body and lets the guards run', async () => {
    const json = { 'content-type': 'application/json' };
    const ok = await post('{"confirm":true}', json);
    assert.deepEqual([ok.answered, ok.body, ok.error], [false, { confirm: true }, undefined]);
    const cases: [string, Record<string, string>, SubmitBodyError][] = [
      ['x', { 'content-type': 'text/plain' }, 'INVALID_JSON'],
      ['{"confirm":true,"confirm":true}', json, 'INVALID_JSON'],
      ['{"confirm":', json, 'INVALID_JSON'],
      [BIG, json, 'TOO_LONG'],
      [BIG, { ...json, 'content-length': String(BIG.length) }, 'TOO_LONG'],
    ];
    for (const [body, headers, reason] of cases) {
      const out = await post(body, headers);
      assert.deepEqual([out.answered, out.error, out.consumed], [false, reason, true], body);
    }
  });

  it('AC-CLM-03-05 a shopless session gets 403, a shop session the canonical 400/413', async () => {
    let calls = 0;
    const service = { submit: async () => void calls++ };
    const controller = new ClaimSubmissionsController(service as never);
    const actor = { userId: 'u1', merchantId: 'm1', role: 'OWNER', sessionId: 's1' };
    const key = 'key-0000000000000001';
    for (const reason of ['INVALID_JSON', 'TOO_LONG'] as const) {
      const shopless = {
        claimSubmitBodyError: reason,
        actorContext: { ...actor, merchantId: null },
      };
      const denied = await failure(controller.submit(shopless as never, CLAIM, key, undefined));
      assert.deepEqual([denied.status, denied.error.code], [403, 'FORBIDDEN']);
      const shop = { claimSubmitBodyError: reason, actorContext: actor };
      const refused = await failure(controller.submit(shop as never, CLAIM, key, undefined));
      const tooLarge = reason === 'TOO_LONG';
      assert.equal(refused.status, tooLarge ? 413 : 400);
      assert.equal(refused.error.code, tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR');
      assert.equal(refused.error.retryable, false);
      assert.deepEqual(
        refused.error.fields.map((f: { field: string; code: string }) => [f.field, f.code]),
        [['body', reason]]
      );
    }
    assert.equal(calls, 0);
  });
});

/**
 * The production chain (applyBodyParsers, global JSON parser last) on a real Express app; the route
 * stands in for the guards and controller by reporting what the request reached them with.
 */
function productionChain() {
  const adapter = new ExpressAdapter();
  applyBodyParsers(
    {
      set: (setting: string, value: unknown) => adapter.set(setting, value),
      use: (...args: unknown[]) => adapter.use(...args),
      useBodyParser: (type: string, options: unknown) =>
        adapter.useBodyParser(type as 'json', false, options as never),
    } as never,
    1024
  );
  const app = adapter.getInstance();
  app.use((req: { claimSubmitBodyError?: string; body?: unknown }, res: any) =>
    res.status(200).json({ error: req.claimSubmitBodyError ?? null, body: req.body ?? null })
  );
  app.use((err: { status?: number }, _req: unknown, res: any, _next: unknown) =>
    res.status(err.status ?? 500).json({ parser: true })
  );
  return app;
}

describe('AC-CLM-03 D1 no later parser answers a refused submit body before the guards', () => {
  it('reaches the route with the reason recorded, whatever the global parser would have said', async () => {
    const app = productionChain();
    const cases: [string, string, SubmitBodyError][] = [
      // Declared too long, in a charset the global parser would answer 415.
      ['x'.repeat(2000), 'application/json; charset=iso-8859-1', 'TOO_LONG'],
      // Declared too long and malformed: the global parser would read it and answer 400.
      ['x'.repeat(2000), 'application/json', 'TOO_LONG'],
      // Beyond the global parser's own limit: it would answer 413.
      ['x'.repeat(100_000), 'application/json', 'TOO_LONG'],
      ['{"confirm":', 'application/json; charset=iso-8859-1', 'INVALID_JSON'],
    ];
    for (const [body, type, reason] of cases) {
      const res = await request(app).post(PATH).set('content-type', type).send(body);
      assert.deepEqual([res.status, res.body], [200, { error: reason, body: null }], type);
    }
  });
});

import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { ExpressAdapter } from '@nestjs/platform-express';
import request from 'supertest';
import type { CanonicalApiException } from '../auth/auth.service';
import { applyBodyParsers } from '../body-parsers';
import {
  hasBody,
  type MoneyBodyError,
  raiseMoneyBodyError,
  registerFindingCaseGuard,
  rewriteCasePath,
} from './finding-case-guard';

const FINDING = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';

test('AC-CAS-01-05 an undecodable id is rewritten; other targets are untouched', () => {
  for (const raw of ['%FF', '%E0%A4%A', 'ab%ZZ'])
    assert.equal(
      rewriteCasePath(`/api/v1/findings/${raw}/case?x=1`),
      '/api/v1/findings/invalid/case?x=1'
    );
  assert.equal(
    rewriteCasePath('http://h/API/V1/Findings/%FF/Case/'),
    'http://h/API/V1/Findings/invalid/Case/'
  );
  for (const url of [
    `/api/v1/findings/${FINDING}/case`,
    '/api/v1/orders/%FF',
    '/api/v1/findings/%FF',
  ])
    assert.equal(rewriteCasePath(url), url);
});

type Middleware = (req: unknown, res: unknown, next: () => void) => void;

test('AC-CAS-01-05 a body on either case route is refused; a decimal zero length is no body', () => {
  assert.equal(hasBody({}), false);
  for (const length of ['0', '00', '000'])
    assert.equal(hasBody({ 'content-length': length }), false);
  for (const length of ['1', '01', '-0', '+0', '0x0', 'abc'])
    assert.equal(hasBody({ 'content-length': length }), true, length);
  assert.equal(hasBody({ 'transfer-encoding': 'chunked' }), true);
  const run = (method: string, url: string, headers: Record<string, string>) => {
    let status = 0;
    let passed = false;
    const req = { method, url, headers, resume: () => undefined };
    const res = { writeHead: (s: number) => (status = s), end: () => undefined };
    registerFindingCaseGuard({ use: (fn: Middleware) => fn(req, res, () => (passed = true)) });
    return { status, passed, url: req.url };
  };
  const path = `/api/v1/findings/${FINDING}/case`;
  assert.deepEqual(run('POST', path, { 'content-length': '2' }), {
    status: 400,
    passed: false,
    url: path,
  });
  assert.equal(run('GET', path, { 'transfer-encoding': 'chunked' }).status, 400);
  assert.equal(run('POST', path, { 'content-length': '00' }).passed, true);
  assert.equal(run('PUT', path, { 'content-length': '2' }).passed, true);
  assert.equal(run('GET', '/api/v1/findings/%FF/case', {}).url, '/api/v1/findings/invalid/case');
});

/** Runs the guard on a PATCH carrying `body`; resolves when it answers or passes the request on. */
function patch(url: string, body: string, headers: Record<string, string> = {}) {
  type Out = {
    status: number;
    passed: boolean;
    body?: unknown;
    text: string;
    error?: MoneyBodyError;
    consumed?: boolean;
  };
  return new Promise<Out>((done) => {
    const req = Object.assign(new PassThrough(), {
      method: 'PATCH',
      url,
      headers: { 'content-type': 'application/json', ...headers },
      body: undefined as unknown,
      caseMoneyBodyError: undefined as MoneyBodyError | undefined,
      _body: false,
    });
    let text = '';
    const res = {
      writeHead: (s: number) => void (status = s),
      end: (t: string) => {
        text = t;
        done({ status, passed: false, text });
      },
    };
    let status = 0;
    registerFindingCaseGuard({
      use: (fn: Middleware) =>
        fn(req, res, () =>
          done({
            status,
            passed: true,
            body: req.body,
            text,
            error: req.caseMoneyBodyError,
            consumed: req._body,
          })
        ),
    });
    req.end(body);
  });
}

test('AC-CAS-02-04 the money route reads its own strict body; a refused body waits for the guards', async () => {
  const path = `/api/v1/findings/${FINDING}/case/money`;
  const ok = await patch(path, '{"received_vnd":5000}');
  assert.deepEqual([ok.passed, ok.body, ok.error], [true, { received_vnd: 5000 }, undefined]);
  const big = `{"verified_vnd":1${' '.repeat(2000)}}`;
  const cases: [string, Record<string, string>, MoneyBodyError][] = [
    ['{"received_vnd":1,"received_vnd":2}', {}, 'INVALID_JSON'],
    ['{"x":', {}, 'INVALID_JSON'],
    ['', {}, 'INVALID_JSON'],
    ['{"received_vnd":1}', { 'content-type': 'text/plain' }, 'INVALID_JSON'],
    [big, {}, 'TOO_LONG'],
    [big, { 'content-length': String(big.length) }, 'TOO_LONG'],
  ];
  for (const [body, headers, reason] of cases) {
    // D4: the guard answers nothing itself, so the session and permission guards still run first.
    const res = await patch(path, body, headers);
    assert.deepEqual([res.status, res.passed, res.error, res.consumed], [0, true, reason, true]);
    // After authorization the controller raises the canonical envelope; no submitted text.
    const thrown = (() => {
      try {
        raiseMoneyBodyError({ caseMoneyBodyError: reason });
      } catch (e) {
        return e as CanonicalApiException;
      }
    })();
    const [status, code] =
      reason === 'TOO_LONG' ? [413, 'PAYLOAD_TOO_LARGE'] : [400, 'VALIDATION_ERROR'];
    assert.equal(thrown?.getStatus(), status);
    const error = (thrown?.getResponse() as { error: Record<string, unknown> }).error;
    assert.equal(error.code, code);
    assert.equal(error.retryable, false);
    assert.deepEqual(
      (error.fields as { code: string; field: string }[]).map((f) => [f.field, f.code]),
      [['body', reason]]
    );
  }
  assert.doesNotThrow(() => raiseMoneyBodyError({}));
  assert.equal(
    rewriteCasePath(`/api/v1/findings/%FF/case/money`),
    '/api/v1/findings/invalid/case/money'
  );
});

/**
 * The production chain (applyBodyParsers, global JSON parser last) on a real Express app; the route
 * stands in for the guards and controller by reporting what the request reached them with.
 */
function productionChain() {
  const adapter = new ExpressAdapter();
  applyBodyParsers(
    {
      use: (...args: unknown[]) => adapter.use(...args),
      set: (setting: string, value: unknown) => adapter.set(setting, value),
      useBodyParser: (type: string, options: unknown) =>
        adapter.useBodyParser(type as 'json', false, options as never),
    } as never,
    1024
  );
  const app = adapter.getInstance();
  app.use((req: { caseMoneyBodyError?: string; body?: unknown }, res: any) =>
    res.status(200).json({ error: req.caseMoneyBodyError ?? null, body: req.body ?? null })
  );
  app.use((err: { status?: number }, _req: unknown, res: any, _next: unknown) =>
    res.status(err.status ?? 500).json({ parser: true })
  );
  return app;
}

test('AC-CAS-02-04 no later parser answers a refused money body before the guards', async () => {
  const app = productionChain();
  const path = `/api/v1/findings/${FINDING}/case/money`;
  const cases: [string, string, MoneyBodyError][] = [
    // Declared too long, in a charset the global parser would answer 415.
    ['x'.repeat(2000), 'application/json; charset=iso-8859-1', 'TOO_LONG'],
    // Declared too long and malformed: the global parser would read it and answer 400.
    ['x'.repeat(2000), 'application/json', 'TOO_LONG'],
    // Beyond the global parser's own limit: it would answer 413.
    ['x'.repeat(100_000), 'application/json', 'TOO_LONG'],
    ['{"x":', 'application/json; charset=iso-8859-1', 'INVALID_JSON'],
  ];
  for (const [body, type, reason] of cases) {
    const res = await request(app).patch(path).set('content-type', type).send(body);
    assert.deepEqual([res.status, res.body], [200, { error: reason, body: null }], type);
  }
});

import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { hasBody, registerFindingCaseGuard, rewriteCasePath } from './finding-case-guard';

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
  return new Promise<{ status: number; passed: boolean; body?: unknown; text: string }>((done) => {
    const req = Object.assign(new PassThrough(), {
      method: 'PATCH',
      url,
      headers: { 'content-type': 'application/json', ...headers },
      body: undefined as unknown,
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
        fn(req, res, () => done({ status, passed: true, body: req.body, text })),
    });
    req.end(body);
  });
}

test('AC-CAS-02-04 the money route reads its own strict body; 400 and 413 echo nothing', async () => {
  const path = `/api/v1/findings/${FINDING}/case/money`;
  const ok = await patch(path, '{"received_vnd":5000}');
  assert.deepEqual([ok.passed, ok.body], [true, { received_vnd: 5000 }]);
  for (const bad of ['{"received_vnd":1,"received_vnd":2}', '{"x":', '']) {
    const res = await patch(path, bad);
    assert.deepEqual([res.status, res.passed], [400, false], bad);
    assert.equal(JSON.parse(res.text).error.fields[0].code, 'INVALID_JSON');
  }
  const big = `{"verified_vnd":1${' '.repeat(2000)}}`;
  assert.equal((await patch(path, big)).status, 413);
  assert.equal((await patch(path, big, { 'content-length': String(big.length) })).status, 413);
  assert.equal(
    rewriteCasePath(`/api/v1/findings/%FF/case/money`),
    '/api/v1/findings/invalid/case/money'
  );
});

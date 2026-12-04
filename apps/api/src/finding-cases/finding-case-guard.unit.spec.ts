import assert from 'node:assert/strict';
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

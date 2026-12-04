import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerCasePeriodGuard, rewritePeriodsPath } from './case-period-guard';

const FINDING = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const BASE = '/api/v1/findings';

test('AC-CAS-04-06 an undecodable id or period is rewritten; other targets are untouched', () => {
  for (const raw of ['%FF', '%E0%A4%A', 'ab%ZZ']) {
    assert.equal(
      rewritePeriodsPath(`${BASE}/${raw}/case/periods?x=1`),
      `${BASE}/invalid/case/periods?x=1`
    );
    assert.equal(
      rewritePeriodsPath(`${BASE}/${FINDING}/case/periods/${raw}/`),
      `${BASE}/${FINDING}/case/periods/invalid/`
    );
  }
  assert.equal(
    rewritePeriodsPath('http://h/API/V1/Findings/%FF/Case/Periods/%FF'),
    'http://h/API/V1/Findings/invalid/Case/Periods/invalid'
  );
  for (const url of [
    `${BASE}/${FINDING}/case/periods/2026-12`,
    `${BASE}/${FINDING}/case/periods`,
    `${BASE}/%FF/case`,
    `${BASE}/%FF/case/periods/2026-12/extra`,
  ])
    assert.equal(rewritePeriodsPath(url), url);
});

type Middleware = (req: unknown, res: unknown, next: () => void) => void;

test('AC-CAS-04-06 a body on either period route is refused before routing', () => {
  const run = (method: string, url: string, headers: Record<string, string>) => {
    let status = 0;
    let passed = false;
    const req = { method, url, headers, resume: () => undefined };
    const res = { writeHead: (s: number) => (status = s), end: () => undefined };
    registerCasePeriodGuard({ use: (fn: Middleware) => fn(req, res, () => (passed = true)) });
    return { status, passed, url: req.url };
  };
  const list = `${BASE}/${FINDING}/case/periods`;
  const carry = `${list}/2026-12`;
  assert.deepEqual(run('PUT', carry, { 'content-length': '2' }), {
    status: 400,
    passed: false,
    url: carry,
  });
  assert.equal(run('GET', `${list}/`, { 'transfer-encoding': 'chunked' }).status, 400);
  assert.equal(run('PUT', carry, { 'content-length': '00' }).passed, true);
  assert.equal(run('PUT', carry, {}).passed, true);
  assert.equal(run('POST', carry, { 'content-length': '2' }).passed, true);
  assert.equal(run('PUT', `${BASE}/${FINDING}/case`, { 'content-length': '2' }).passed, true);
  assert.equal(
    run('PUT', `${BASE}/%FF/case/periods/2026-12`, {}).url,
    `${BASE}/invalid/case/periods/2026-12`
  );
});

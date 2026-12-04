import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { importListQuery, importReadQuery, lineListQuery } from './bank-statement-read-query';
import { shopActor } from './bank-statement-reads.controller';
import { registerBankStatementReadsGuard, rewriteBankReadPath } from './bank-statement-reads-guard';

const BASE = '/api/v1/bank-statements/imports';
const IMPORT = '2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a';

function fieldOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    const [f] = err.fields ?? [];
    return `${f.field}:${f.code}`;
  }
  assert.fail('expected a 400');
}

test('AC-IMP-05-10 unknown, repeated, undecodable keys and bad values are 400 naming the parameter', () => {
  assert.deepEqual(importListQuery(BASE), { limit: 50, cursor: null });
  assert.deepEqual(lineListQuery(`${BASE}/${IMPORT}/lines?status=ERROR&direction=CREDIT&limit=5`), {
    status: 'ERROR',
    direction: 'CREDIT',
    issueCode: null,
    limit: 5,
    cursor: null,
  });
  // The tenant is never a parameter; an unknown key is reported without its name.
  assert.equal(
    fieldOf(() => importListQuery(`${BASE}?merchant_id=x`)),
    'query:UNKNOWN_PARAMETER'
  );
  assert.equal(
    fieldOf(() => importReadQuery(`${BASE}/${IMPORT}?limit=1`)),
    'query:UNKNOWN_PARAMETER'
  );
  assert.equal(
    fieldOf(() => lineListQuery(`${BASE}/x/lines?status=ERROR&status=VALID`)),
    'status:DUPLICATE_PARAMETER'
  );
  assert.equal(
    fieldOf(() => lineListQuery(`${BASE}/x/lines?status=%FF`)),
    'query:INVALID_ENCODING'
  );
  for (const [q, expected] of [
    ['limit=0', 'limit:OUT_OF_RANGE'],
    ['limit=101', 'limit:OUT_OF_RANGE'],
    ['status=error', 'status:INVALID_FORMAT'],
    ['direction=credit', 'direction:INVALID_FORMAT'],
    ['direction=IN', 'direction:INVALID_FORMAT'],
    ['issue_code=bad-code', 'issue_code:INVALID_FORMAT'],
    ['cursor=a.b', 'cursor:INVALID_CURSOR'],
  ]) {
    assert.equal(
      fieldOf(() => lineListQuery(`${BASE}/x/lines?${q}`)),
      expected,
      q
    );
  }
});

test('AC-IMP-05-11 a shopless session is 403; a GET with a body is 400 unread; an undecodable id is rewritten', async () => {
  for (const actorContext of [undefined, { userId: 'u', merchantId: '' }]) {
    assert.throws(
      () => shopActor({ actorContext } as never),
      (e: unknown) => e instanceof CanonicalApiException && e.getStatus() === 403
    );
  }
  assert.equal(rewriteBankReadPath(`${BASE}/%FF`), `${BASE}/invalid`);
  assert.equal(rewriteBankReadPath(`${BASE}/%FF/lines?x=%FF`), `${BASE}/invalid/lines?x=%FF`);
  assert.equal(rewriteBankReadPath(`${BASE}/${IMPORT}`), `${BASE}/${IMPORT}`);
  // The exact-match command keeps its own guard.
  assert.equal(rewriteBankReadPath(`${BASE}/%FF/exact-matches`), `${BASE}/%FF/exact-matches`);

  let middleware: (req: any, res: any, next: () => void) => void = () => {};
  registerBankStatementReadsGuard({ use: (fn: typeof middleware) => (middleware = fn) });
  const run = (method: string, url: string, headers: Record<string, string>) => {
    const out = { next: false, status: 0, body: '', resumed: false, url };
    const req = { method, url, headers, resume: () => (out.resumed = true) };
    const res = {
      writeHead: (status: number) => (out.status = status),
      end: (body: string) => (out.body = body),
    };
    middleware(req, res, () => (out.next = true));
    out.url = req.url;
    return out;
  };
  const withBody = run('GET', `${BASE}/${IMPORT}/lines`, { 'content-length': '2' });
  assert.equal(withBody.status, 400);
  assert.equal(withBody.next, false);
  assert.equal(withBody.resumed, true);
  assert.equal(JSON.parse(withBody.body).error.fields[0].code, 'NOT_ALLOWED');
  assert.equal(run('HEAD', BASE, { 'transfer-encoding': 'chunked' }).status, 400);
  assert.equal(run('GET', BASE, { 'content-length': '00' }).next, true);
  assert.equal(run('GET', `${BASE}/%FF`, {}).url, `${BASE}/invalid`);
  // The upload keeps its own body reader.
  assert.equal(run('POST', BASE, { 'content-length': '20' }).next, true);
});

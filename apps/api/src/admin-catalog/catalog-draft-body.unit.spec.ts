import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { registerAdminCatalogBodySkip, rewriteRowPath } from './admin-catalog-body';

type Middleware = (req: any, res: unknown, next: () => void) => void;
function reader(): Middleware {
  let middleware: Middleware = () => undefined;
  registerAdminCatalogBodySkip({ use: (fn: Middleware) => (middleware = fn) });
  return middleware;
}

function request(method: string, url: string, headers: Record<string, string> = {}) {
  return Object.assign(new PassThrough(), {
    method,
    url,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

const BASE = '/api/v1/admin/carrier-catalog/revisions';

test('AC-ADM-01-07 the draft create and row edit bodies are kept as text for the service', async () => {
  const middleware = reader();
  const post = request('POST', BASE);
  const posted = new Promise<void>((resolve) => middleware(post, {}, resolve));
  post.end('{"catalog_revision":"CATALOG-2027-01-01"}');
  await posted;
  assert.equal((post as any).adminCatalogBody, '{"catalog_revision":"CATALOG-2027-01-01"}');

  const id = '123e4567-e89b-42d3-a456-426614174000';
  const patch = request('PATCH', `${BASE}/CATALOG-2027-01-01/carriers/${id}`, {
    'content-type': 'text/plain',
  });
  const patched = new Promise<void>((resolve) => middleware(patch, {}, resolve));
  patch.end('{"name":"x"}');
  await patched;
  assert.equal((patch as any).adminCatalogBody, null);

  // The A1 list keeps draining any body unread.
  const get = request('GET', BASE);
  const got = new Promise<void>((resolve) => middleware(get, {}, resolve));
  get.end('{"not json');
  await got;
  assert.deepEqual((get as any).body, {});
  assert.equal((get as any).adminCatalogBody, undefined);
});

test('AC-ADM-01-07 an oversized body gets the canonical 413 and an undecodable segment is rewritten', () => {
  const middleware = reader();
  const big = request('POST', BASE, { 'content-length': '5000' });
  let status = 0;
  let text = '';
  const res = {
    writeHead: (code: number) => (status = code),
    end: (body: string) => (text = body),
  };
  let passed = false;
  middleware(big, res, () => (passed = true));
  assert.equal(passed, false);
  assert.equal(status, 413);
  assert.equal(JSON.parse(text).error.code, 'PAYLOAD_TOO_LARGE');

  assert.equal(
    rewriteRowPath(`${BASE}/%FF/carriers/%E0%A4%A?x=1`),
    `${BASE}/invalid/carriers/invalid?x=1`
  );
  const ok = `${BASE}/CATALOG-2027-01-01/mappings/abc/`;
  assert.equal(rewriteRowPath(ok), ok);
  assert.equal(rewriteRowPath(`${BASE}/%FF`), `${BASE}/%FF`);
});

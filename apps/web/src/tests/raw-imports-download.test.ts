import * as assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { beforeEach, test } from 'node:test';
import type { RawImport } from '@shipde/contracts';
import { downloadRawImport, sha256Hex } from '@/features/raw-imports/raw-import-download';
import { RawImportApiError } from '@/features/raw-imports/raw-imports-api';

// FEAT-IMP-01 Slice B2 (D23, D24): the download request, the browser-side check and fixed text.
const storage = new Map<string, string>([['shipde_session_ref', 'session-token']]);
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => storage.get(k) ?? null },
  window: { localStorage: { getItem: (k: string) => storage.get(k) ?? null } },
});

const SECRET = 'internal detail: bucket raw-imports on store-host-3';
const BYTES = new TextEncoder().encode('ma_van_don,cod\nGHN000001,250000\n');
const record = (over: Partial<RawImport> = {}): RawImport => ({
  id: '00000000-0000-4000-8000-000000000007',
  source_type: 'CARRIER_STATEMENT',
  file_name: 'bang-ke-thang-11.csv',
  content_type: 'text/csv',
  size_bytes: BYTES.length,
  sha256: createHash('sha256').update(BYTES).digest('hex'),
  uploaded_by_user_id: '11111111-1111-4111-8111-111111111111',
  created_at: '2026-12-04T03:00:00.000Z',
  ...over,
});

type Seen = { url: URL; init: RequestInit };
let seen: Seen[] = [];
function answer(status: number, body: BodyInit | null, headers: Record<string, string> = {}) {
  globalThis.fetch = (async (input: string, init: RequestInit) => {
    seen.push({ url: new URL(input), init });
    return new Response(body, { status, headers });
  }) as unknown as typeof fetch;
}
const failure = (status: number, code: string) =>
  JSON.stringify({
    error: { code, message: SECRET, retryable: status >= 500 },
    meta: { correlation_id: `corr-${status}` },
  });
const rejected = (promise: Promise<unknown>) =>
  promise.then(
    () => assert.fail('resolved'),
    (e: unknown) => e as RawImportApiError
  );

beforeEach(() => {
  seen = [];
});

test('AC-IMP-01-22: bearer GET of /content; matching bytes come back typed as the record', async () => {
  answer(200, BYTES, { 'content-type': 'text/csv', 'x-correlation-id': 'd1' });
  const blob = await downloadRawImport('session-token', record());
  const { url, init } = seen[0];
  assert.equal(url.pathname, '/api/v1/raw-imports/00000000-0000-4000-8000-000000000007/content');
  assert.equal(init.method, undefined);
  assert.equal((init.headers as Record<string, string>).Authorization, 'Bearer session-token');
  assert.equal(init.cache, 'no-store');
  assert.equal(blob.type, 'text/csv');
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), BYTES);
  assert.equal(await sha256Hex(BYTES.buffer as ArrayBuffer), record().sha256);
});

test('AC-IMP-01-23: other size or checksum, or no Web Crypto, saves nothing', async () => {
  answer(200, BYTES.slice(1), { 'x-correlation-id': 'd2' });
  const shorter = await rejected(downloadRawImport('session-token', record()));
  assert.equal(shorter.kind, 'mismatch');
  assert.equal(shorter.correlationId, 'd2');

  answer(200, BYTES);
  const other = await rejected(
    downloadRawImport('session-token', record({ sha256: 'ab'.repeat(32) }))
  );
  assert.equal(other.kind, 'mismatch');
  assert.ok(other.correlationId.length > 0);

  const realCrypto = globalThis.crypto;
  // An insecure origin keeps getRandomValues but has no crypto.subtle.
  const insecure = { getRandomValues: realCrypto.getRandomValues.bind(realCrypto) };
  Object.defineProperty(globalThis, 'crypto', { value: insecure, configurable: true });
  try {
    answer(200, BYTES);
    const unchecked = await rejected(downloadRawImport('session-token', record()));
    assert.equal(unchecked.kind, 'unverified');
  } finally {
    Object.defineProperty(globalThis, 'crypto', { value: realCrypto, configurable: true });
  }
});

test('AC-IMP-01-24: each refusal maps to a fixed kind with its correlation id, never server text', async () => {
  const cases: [number, BodyInit | null, string][] = [
    [404, failure(404, 'RAW_IMPORT_NOT_FOUND'), 'not-found'],
    [500, failure(500, 'RAW_IMPORT_INTEGRITY_FAILED'), 'integrity'],
    [500, failure(500, 'INTERNAL_ERROR'), 'unavailable'],
    [503, failure(503, 'STORAGE_UNAVAILABLE'), 'unavailable'],
    [403, failure(403, 'FORBIDDEN'), 'forbidden'],
    [401, failure(401, 'SESSION_INVALID'), 'session'],
    [204, null, 'unavailable'],
  ];
  for (const [status, body, kind] of cases) {
    answer(status, body, { 'content-type': 'application/json' });
    const error = await rejected(downloadRawImport('session-token', record()));
    assert.ok(error instanceof RawImportApiError);
    assert.equal(error.kind, kind, `status ${status}`);
    assert.ok(!error.message.includes('internal'), 'server text is never shown');
    if (body) assert.equal(error.correlationId, `corr-${status}`);
    else assert.ok(error.correlationId.length > 0);
  }

  globalThis.fetch = (async () => {
    throw new TypeError('network down');
  }) as unknown as typeof fetch;
  const offline = await rejected(downloadRawImport('session-token', record()));
  assert.equal(offline.kind, 'unavailable');
});

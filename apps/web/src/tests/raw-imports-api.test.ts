import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  PAGE_SIZE,
  RawImportApiError,
  fetchRawImports,
  isRawImport,
  uploadRawImport,
} from '@/features/raw-imports/raw-imports-api';

// FEAT-IMP-01 Slice B1 (D20, D21): request shape, strict decoding and fixed failure text.
const storage = new Map<string, string>([['shipde_session_ref', 'session-token']]);
Object.assign(globalThis, {
  localStorage: { getItem: (k: string) => storage.get(k) ?? null },
  window: { localStorage: { getItem: (k: string) => storage.get(k) ?? null } },
});

const SECRET = 'internal detail: bucket raw-imports on store-host-3';
const record = (n: number, over: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  source_type: 'CARRIER_STATEMENT',
  file_name: `bang-ke-${n}.csv`,
  content_type: 'text/csv',
  size_bytes: 2048,
  sha256: 'ab'.repeat(32),
  uploaded_by_user_id: '11111111-1111-4111-8111-111111111111',
  created_at: '2026-12-04T03:00:00.000Z',
  ...over,
});

type Seen = { url: URL; init: RequestInit };
let seen: Seen[] = [];
function answer(status: number, body: unknown, headers: Record<string, string> = {}) {
  globalThis.fetch = (async (input: string, init: RequestInit) => {
    seen.push({ url: new URL(input), init });
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    });
  }) as unknown as typeof fetch;
}
const failure = (status: number, code: string, fields: unknown[] = []) => ({
  error: { code, message: SECRET, retryable: status >= 500, fields },
  meta: { correlation_id: `corr-${status}` },
});

beforeEach(() => {
  seen = [];
});

test('SRC-02 A3: an order source file is valid in the existing raw import reader', () => {
  assert.equal(isRawImport(record(1, { source_type: 'SOURCE_ORDER' })), true);
  assert.equal(isRawImport(record(2, { source_type: '__proto__' })), false);
});

test('AC-IMP-01-18: the exact bytes go out as octet-stream; 201 stored, 200 duplicate', async () => {
  const file = new Blob([new Uint8Array([0x61, 0x2c, 0x62, 0x0a])]);
  answer(201, {
    data: { raw_import: record(1), duplicate: false },
    meta: { correlation_id: 'c1' },
  });
  const stored = await uploadRawImport('session-token', 'BANK_STATEMENT', file, 'Sao kê 01.csv');
  assert.equal(stored.duplicate, false);
  const { url, init } = seen[0];
  assert.equal(url.pathname, '/api/v1/raw-imports');
  assert.equal(url.searchParams.get('source_type'), 'BANK_STATEMENT');
  assert.equal(url.searchParams.get('file_name'), 'Sao kê 01.csv');
  assert.equal(init.method, 'POST');
  assert.equal(init.body, file);
  const headers = init.headers as Record<string, string>;
  assert.equal(headers['Content-Type'], 'application/octet-stream');
  assert.equal(headers.Authorization, 'Bearer session-token');

  answer(200, { data: { raw_import: record(1), duplicate: true }, meta: { correlation_id: 'c2' } });
  const again = await uploadRawImport('session-token', 'BANK_STATEMENT', file, 'x.csv');
  assert.equal(again.duplicate, true);
  assert.equal(again.rawImport.file_name, 'bang-ke-1.csv');
});

test('AC-IMP-01-19: refusals map to fixed text; an off-contract 2xx is unconfirmed', async () => {
  const file = new Blob(['a']);
  const cases: [number, unknown, string][] = [
    [
      400,
      failure(400, 'INVALID_FILE_TYPE', [{ field: 'file_name', code: 'INVALID_FILE_TYPE' }]),
      'validation',
    ],
    [413, failure(413, 'FILE_TOO_LARGE'), 'too-large'],
    [415, failure(415, 'UNSUPPORTED_MEDIA_TYPE'), 'media-type'],
    [503, failure(503, 'STORAGE_UNAVAILABLE'), 'unavailable'],
    [
      201,
      { data: { raw_import: record(1), duplicate: true }, meta: { correlation_id: 'c3' } },
      'unconfirmed',
    ],
    [
      202,
      { data: { raw_import: record(1), duplicate: false }, meta: { correlation_id: 'c4' } },
      'unconfirmed',
    ],
  ];
  for (const [status, body, kind] of cases) {
    answer(status, body);
    const error = await uploadRawImport('session-token', 'CARRIER_STATEMENT', file, 'a.csv').then(
      () => assert.fail(`${status} resolved`),
      (e: unknown) => e as RawImportApiError
    );
    assert.ok(error instanceof RawImportApiError);
    assert.equal(error.kind, kind, `status ${status}`);
    assert.ok(!error.message.includes('internal'), 'server text is never shown');
    assert.ok(error.correlationId.length > 0);
  }
  answer(400, failure(400, 'EMPTY_FILE', [{ field: 'file', code: 'EMPTY_FILE', message: SECRET }]));
  const empty = await uploadRawImport('session-token', 'CARRIER_STATEMENT', file, 'a.csv').catch(
    (e: RawImportApiError) => e
  );
  assert.deepEqual((empty as RawImportApiError).fieldMessages, ['Tệp không có nội dung.']);
  assert.equal((empty as RawImportApiError).correlationId, 'corr-400');

  globalThis.fetch = (async () => {
    throw new TypeError('network down');
  }) as unknown as typeof fetch;
  const offline = await uploadRawImport('session-token', 'CARRIER_STATEMENT', file, 'a.csv').catch(
    (e: RawImportApiError) => e
  );
  assert.equal((offline as RawImportApiError).kind, 'unavailable');
});

test('AC-IMP-01-20: list paging and filter query, strict item decode', async () => {
  answer(200, {
    data: { items: [record(1), record(2)], has_more: true },
    meta: { correlation_id: 'l1' },
  });
  const page = await fetchRawImports(
    'session-token',
    'BANK_STATEMENT',
    PAGE_SIZE,
    new AbortController().signal
  );
  assert.equal(page.items.length, 2);
  assert.equal(page.hasMore, true);
  assert.equal(seen[0].url.searchParams.get('limit'), '25');
  assert.equal(seen[0].url.searchParams.get('offset'), '25');
  assert.equal(seen[0].url.searchParams.get('source_type'), 'BANK_STATEMENT');

  for (const bad of [
    record(3, { sha256: 'AB'.repeat(32) }),
    record(3, { size_bytes: 0 }),
    record(3, { created_at: '2026-02-30T00:00:00Z' }),
    record(3, { storage_path: 'raw-imports/m1/x' }),
    record(3, { source_type: 'SOURCE_ORDERS' }),
  ]) {
    assert.equal(isRawImport(bad), false);
    answer(200, {
      data: { items: [record(1), bad], has_more: false },
      meta: { correlation_id: 'l2' },
    });
    const error = await fetchRawImports('session-token', '', 0, new AbortController().signal).catch(
      (e: RawImportApiError) => e
    );
    assert.equal((error as RawImportApiError).kind, 'unavailable', 'never a partial page');
  }
  answer(400, failure(400, 'VALIDATION_ERROR'));
  const invalid = await fetchRawImports('session-token', '', 0, new AbortController().signal).catch(
    (e: RawImportApiError) => e
  );
  assert.equal((invalid as RawImportApiError).kind, 'validation');
});

test('AC-IMP-01-21: 401 and 403 kinds from the status line, stale when another tab signed in', async () => {
  answer(403, failure(403, 'FORBIDDEN'));
  const forbidden = await fetchRawImports(
    'session-token',
    '',
    0,
    new AbortController().signal
  ).catch((e: RawImportApiError) => e);
  assert.equal((forbidden as RawImportApiError).kind, 'forbidden');
  assert.equal((forbidden as RawImportApiError).correlationId, 'corr-403');

  answer(401, failure(401, 'SESSION_INVALID'));
  const session = await fetchRawImports('session-token', '', 0, new AbortController().signal).catch(
    (e: RawImportApiError) => e
  );
  assert.equal((session as RawImportApiError).kind, 'session');
  storage.set('shipde_session_ref', 'newer-token');
  const stale = await fetchRawImports('session-token', '', 0, new AbortController().signal).catch(
    (e: RawImportApiError) => e
  );
  assert.equal((stale as RawImportApiError).kind, 'stale-session');
  storage.set('shipde_session_ref', 'session-token');
});

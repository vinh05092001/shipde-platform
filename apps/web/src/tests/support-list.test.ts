import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { SupportRequestError } from '@/features/support/support-api';
import { fetchSupportList } from '@/features/support/support-thread-api';

// FEAT-SUP-01 Slice B2, AC-SUP-11 list part (B2.1): the list read asks for one extra row,
// sends only the chosen filters, and fails as a whole on any malformed row.
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const row = (n: number, over: Record<string, unknown> = {}) => ({
  id: `c0000000-0000-0000-0000-${String(n).padStart(12, '0')}`,
  subject: `Yêu cầu ${n}`,
  status: 'OPEN',
  context_type: 'NONE',
  context_id: null,
  created_at: '2026-12-02T03:04:05.000Z',
  ...over,
});

function answer(status: number, body: unknown, urls: string[]) {
  globalThis.fetch = (async (url: string) => {
    urls.push(String(url));
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
}

const read = (filter = { status: '', context_type: '', offset: 0 } as const) =>
  fetchSupportList('t', filter, new AbortController().signal, 'web-req');

test('AC-SUP-11 list: 21 rows mean a next page; 20 are shown; filters go in the query', async () => {
  const urls: string[] = [];
  answer(200, { data: Array.from({ length: 21 }, (_, i) => row(i)) }, urls);
  const page = await fetchSupportList(
    't',
    { status: 'RESOLVED', context_type: 'ORDER', offset: 40 },
    new AbortController().signal,
    'web-req'
  );
  assert.equal(page.rows.length, 20);
  assert.equal(page.more, true);
  const query = new URL(urls[0]).searchParams;
  assert.equal(query.get('limit'), '21');
  assert.equal(query.get('offset'), '40');
  assert.equal(query.get('status'), 'RESOLVED');
  assert.equal(query.get('context_type'), 'ORDER');
});

test('AC-SUP-11 list: no filter is sent when none is chosen; a short page has no next page', async () => {
  const urls: string[] = [];
  answer(200, { data: [row(1)] }, urls);
  const page = await read();
  assert.deepEqual(
    page.rows.map((r) => r.subject),
    ['Yêu cầu 1']
  );
  assert.equal(page.more, false);
  const query = new URL(urls[0]).searchParams;
  assert.equal(query.has('status'), false);
  assert.equal(query.has('context_type'), false);
});

test('AC-SUP-11 list: one malformed row fails the read with the lookup code', async () => {
  answer(
    200,
    { data: [row(1), row(2, { status: 'CLOSED' })], meta: { correlation_id: 'c-1' } },
    []
  );
  await assert.rejects(read(), (e: unknown) => {
    assert.ok(e instanceof SupportRequestError);
    assert.equal(e.kind, 'unavailable');
    assert.equal(e.correlationId, 'c-1');
    return true;
  });
});

test('AC-SUP-11 list: 403 and 401 keep their own kinds', async () => {
  for (const [status, kind] of [
    [403, 'forbidden'],
    [401, 'unauthenticated'],
  ] as const) {
    answer(status, { error: { code: 'X', message: 'SERVER-ONLY' } }, []);
    await assert.rejects(
      read(),
      (e: unknown) => e instanceof SupportRequestError && e.kind === kind
    );
  }
});

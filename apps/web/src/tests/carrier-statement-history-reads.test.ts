import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { fieldMessages } from '@/features/carrier-statements/labels';
import { readFieldMessages } from '@/features/carrier-statements/read-labels';
import { createReadSession } from '@/features/carrier-statements/read-session';
import { getImport, listImports } from '@/features/carrier-statements/statement-reads-api';

// FEAT-IMP-04 Slice B2: the A2 list and one-import reads, their strict decoders (D35, D36), failures (D37, D38) and
// dropped answers.
const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const IMPORT = '22222222-2222-4222-8222-222222222222';
const SUMMARY = {
  id: IMPORT,
  carrier_account_id: ACCOUNT,
  revision: 2,
  status: 'STAGED',
  file_name: 'statement.csv',
  file_size_bytes: 18,
  file_sha256: 'b'.repeat(64),
  mapping_version: 1,
  normalization_version: 1,
  line_count: 1,
  error_line_count: 0,
  warning_line_count: 0,
  batches: [],
  created_by: '33333333-3333-4333-8333-333333333333',
  created_at: '2026-12-04T08:00:00.000Z',
};
const realFetch = globalThis.fetch;
const sent: string[] = [];
function answer(status: number, body: unknown, headers: Record<string, string> = {}) {
  globalThis.fetch = (async (url: string) => {
    sent.push(url);
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers,
    });
  }) as typeof fetch;
}
afterEach(() => {
  globalThis.fetch = realFetch;
  sent.length = 0;
});

test('AC-IMP-04-22: the history asks 20 per page, continues with the received cursor, decodes strictly', async () => {
  answer(200, { data: { items: [SUMMARY], next_cursor: 'abc_-1' }, meta: {} });
  const first = await listImports('tok', ACCOUNT, null);
  assert.ok(first.ok && first.data.items[0].revision === 2 && first.data.nextCursor === 'abc_-1');
  assert.match(
    sent[0],
    new RegExp(`/carrier-statements/imports\\?carrier_account_id=${ACCOUNT}&limit=20$`)
  );
  await listImports('tok', ACCOUNT, 'abc_-1');
  assert.match(sent[1], /&limit=20&cursor=abc_-1$/);
  for (const bad of [
    { ...SUMMARY, issues: [] },
    { ...SUMMARY, revision: 0 },
    { ...SUMMARY, status: 'PROMOTED' },
    { ...SUMMARY, error_line_count: 1, warning_line_count: 1 },
    { ...SUMMARY, batches: [null] },
    { ...SUMMARY, created_at: '2026-02-30T00:00:00Z' },
  ]) {
    answer(200, { data: { items: [bad], next_cursor: null }, meta: {} });
    const result = await listImports('tok', ACCOUNT, null);
    assert.equal(!result.ok && result.kind, 'unknown', JSON.stringify(bad));
  }
  answer(200, { data: { items: [], next_cursor: 7 }, meta: {} });
  assert.equal((await listImports('tok', ACCOUNT, null)).ok, false);
});

test('AC-IMP-04-22: one import reads by id exactly as the upload answered it', async () => {
  answer(200, { data: { ...SUMMARY, issues: [], issues_truncated: false }, meta: {} });
  const one = await getImport('tok', IMPORT);
  assert.ok(one.ok && one.data.id === IMPORT);
  assert.match(sent[0], new RegExp(`/carrier-statements/imports/${IMPORT}$`));
  answer(200, { data: SUMMARY, meta: {} });
  const partial = await getImport('tok', IMPORT);
  assert.equal(!partial.ok && partial.kind, 'unknown');
});

test('AC-IMP-04-24: each read failure is a fixed kind with a safe correlation id and no server text', async () => {
  const cases: [number, unknown, string][] = [
    [401, { error: { code: 'SESSION_INVALID' } }, 'session'],
    [403, {}, 'forbidden'],
    [404, {}, 'not-found'],
    [
      400,
      { error: { fields: [{ field: 'cursor', code: 'INVALID_CURSOR', message: 'x' }] } },
      'invalid',
    ],
    [500, {}, 'unknown'],
    [503, {}, 'unknown'],
    [201, { data: { items: [], next_cursor: null }, meta: {} }, 'unknown'],
    [200, 'not json', 'unknown'],
  ];
  for (const [status, body, kind] of cases) {
    answer(status, { ...(body as object), meta: { correlation_id: 'corr-1' } });
    if (typeof body === 'string') answer(status, body, { 'x-correlation-id': 'bad id!' });
    const result = await listImports('tok', ACCOUNT, null);
    assert.equal(!result.ok && result.kind, kind, String(status));
    assert.equal(!result.ok && result.correlationId, typeof body === 'string' ? null : 'corr-1');
  }
  answer(400, { error: { fields: [{ field: 'cursor', code: 'INVALID_CURSOR' }] } });
  const stale = await listImports('tok', ACCOUNT, 'x');
  assert.deepEqual(!stale.ok && stale.fields, ['cursor:INVALID_CURSOR']);
  globalThis.fetch = (async () => {
    throw new TypeError('network');
  }) as typeof fetch;
  const lost = await getImport('tok', IMPORT);
  assert.equal(!lost.ok && lost.kind, 'unknown');

  assert.match(
    readFieldMessages(['carrier_account_id:NOT_FOUND'])[0],
    /Không tìm thấy tài khoản hãng/
  );
  assert.match(readFieldMessages(['cursor:INVALID_CURSOR'])[0], /trang đầu/);
  assert.match(readFieldMessages(['limit:OUT_OF_RANGE'])[0], /Yêu cầu xem không hợp lệ/);
  // D38: the upload's `body` codes each have their own message, not the generic one.
  const generic = fieldMessages(['body:SOMETHING_ELSE'])[0];
  for (const code of ['INVALID_TYPE', 'UNKNOWN_FIELD', 'INVALID_JSON']) {
    const [message] = fieldMessages([`body:${code}`]);
    assert.notEqual(message, generic, code);
  }
});

test('AC-IMP-04-25: an older read of a panel, an ended section or a changed session is dropped', async () => {
  let current: string | null = 'tok';
  const session = createReadSession('tok', () => current);
  const gates: (() => void)[] = [];
  const slow = (value: string) => () =>
    new Promise<string>((resolve) => gates.push(() => resolve(value)));
  const older = session.run('import', slow('old'));
  const newer = session.run('import', slow('new'));
  const list = session.run('list', slow('list'));
  for (const open of gates.splice(0)) open();
  assert.equal(await older, null);
  assert.equal(await newer, 'new');
  assert.equal(await list, 'list');

  const dropped = session.run('import', slow('import'));
  session.drop('import');
  gates.splice(0)[0]();
  assert.equal(await dropped, null);

  const changed = session.run('list', slow('list'));
  current = 'other';
  gates.splice(0)[0]();
  assert.equal(await changed, null);

  current = 'tok';
  const ended = session.run('list', slow('list'));
  session.end();
  gates.splice(0)[0]();
  assert.equal(await ended, null);
});

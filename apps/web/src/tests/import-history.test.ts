import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ImportSummary } from '@shipde/contracts';
import {
  decodeImportList,
  fetchBranchTemplate,
  historyErrorMessage,
  listBranchImports,
  loadImportAccess,
  resolveImportAccess,
} from '@/features/imports/history-api';
import type { ImportRequestError } from '@/features/imports/import-state';

// FEAT-COM-04 Slice B1b (AC-COM-04-10a, AC-COM-04-10b): pre-gate, history list and template.
const SUMMARY: ImportSummary = {
  id: '11111111-1111-4111-8111-111111111111',
  merchant_id: '22222222-2222-4222-8222-222222222222',
  template_type: 'branches',
  file_name: 'chi-nhanh.csv',
  file_size: 1024,
  file_hash: 'a1b2c3d4',
  mime_type: 'text/csv',
  status: 'BLOCKED',
  revision: 2,
  total_rows: 10,
  valid_rows: 7,
  error_rows: 3,
  warning_rows: 0,
  created_at: '2026-12-02T09:30:00.000Z',
  updated_at: '2026-12-02T09:31:00.000Z',
};
const ME = { data: { role: 'STAFF', custom_role_id: null }, meta: { correlation_id: 'c-me' } };
const roles = (codes: string[]) => ({
  data: {
    roles: [
      { id: 'r1', code: 'STAFF', is_system: true, permissions: codes.map((code) => ({ code })) },
    ],
  },
  meta: { correlation_id: 'c-roles' },
});
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const errorBody = (code: string, corr: string) => ({
  error: { code, message: 'SERVER_SECRET_TEXT' },
  meta: { correlation_id: corr },
});

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;
function stubFetch(handler: Handler): string[] {
  const seen: string[] = [];
  globalThis.fetch = (async (url: unknown, init: RequestInit) => {
    const auth = new Headers(init.headers).get('Authorization') ?? '';
    seen.push(`${String(url)} ${auth}`);
    return handler(String(url), init);
  }) as typeof fetch;
  return seen;
}

test('AC-COM-04-10a: the pre-gate resolves the role the way the app shell does', () => {
  assert.equal(resolveImportAccess(ME, roles(['iam:shop_config'])), true);
  assert.equal(resolveImportAccess(ME, roles(['iam:view_dashboard'])), false);
  // Off-contract answers are never a grant.
  assert.equal(resolveImportAccess({ data: { role: 7 } }, roles(['iam:shop_config'])), null);
  assert.equal(resolveImportAccess(ME, { data: { roles: [{ id: 'r1' }] } }), null);
});

test('AC-COM-04-10a: loadImportAccess maps 401, 403, 5xx and a missing permission', async () => {
  const answer = async (me: Response, list: Response) => {
    const seen = stubFetch((url) => (url.endsWith('/me') ? me.clone() : list.clone()));
    const result = await loadImportAccess('tok-a');
    assert.ok(seen.every((line) => line.endsWith('Bearer tok-a')));
    return result;
  };
  assert.deepEqual(await answer(json(200, ME), json(200, roles(['iam:shop_config']))), {
    answer: 'allowed',
  });
  assert.deepEqual(await answer(json(200, ME), json(200, roles([]))), { answer: 'forbidden' });
  const session = await answer(
    json(401, errorBody('SESSION_INVALID', 'c-401')),
    json(200, roles([]))
  );
  assert.equal(session.answer, 'session');
  assert.equal('error' in session ? session.error?.correlationId : null, 'c-401');
  const denied = await answer(json(200, ME), json(403, errorBody('FORBIDDEN', 'c-403')));
  assert.equal(denied.answer, 'forbidden');
  const down = await answer(json(200, ME), json(503, errorBody('UNAVAILABLE', 'c-503')));
  assert.equal(down.answer, 'unavailable');
  assert.equal('error' in down ? down.error?.correlationId : null, 'c-503');
  const broken = await answer(json(200, ME), json(200, { data: {} }));
  assert.equal(broken.answer, 'unavailable');
});

test('AC-COM-04-10a: the history list is decoded strictly and keeps only rendered fields', () => {
  const ok = { success: true, data: [SUMMARY], meta: { correlation_id: 'c', total: 1 } };
  const page = decodeImportList(ok);
  assert.ok(page);
  assert.equal(page.total, 1);
  assert.deepEqual(Object.keys(page.items[0]).sort(), [
    'created_at',
    'error_rows',
    'file_name',
    'id',
    'revision',
    'status',
    'total_rows',
    'valid_rows',
    'warning_rows',
  ]);
  assert.deepEqual(decodeImportList({ ...ok, data: [] }), { items: [], total: 1 });
  assert.equal(decodeImportList({ ...ok, success: false }), null);
  assert.equal(decodeImportList({ ...ok, meta: { total: 1 } }), null);
  assert.equal(decodeImportList({ ...ok, meta: { correlation_id: 'c' } }), null);
  assert.equal(decodeImportList({ ...ok, data: [SUMMARY, { ...SUMMARY, created_at: 'x' }] }), null);
  assert.equal(decodeImportList({ ...ok, data: [{ ...SUMMARY, status: 'DONE' }] }), null);
});

test('AC-COM-04-10a: listBranchImports sends the token and projects errors safely', async () => {
  const seen = stubFetch(() =>
    json(200, { success: true, data: [SUMMARY], meta: { correlation_id: 'c', total: 1 } })
  );
  assert.equal((await listBranchImports('tok-b')).items.length, 1);
  assert.match(
    seen[0],
    /\/api\/v1\/imports\?template_type=branches&limit=20&offset=0 Bearer tok-b$/
  );
  await listBranchImports('tok-b', 20);
  assert.match(seen[1], /&offset=20 Bearer tok-b$/);
  stubFetch(() => json(500, errorBody('INTERNAL_ERROR', 'c-500')));
  const error = (await listBranchImports('tok-b').catch((e) => e)) as ImportRequestError;
  assert.equal(error.status, 500);
  assert.equal(error.correlationId, 'c-500');
  assert.ok(!JSON.stringify(error).includes('SERVER_SECRET_TEXT'));
  stubFetch(() =>
    json(200, { success: true, data: [{}], meta: { correlation_id: 'c', total: 1 } })
  );
  const malformed = (await listBranchImports('tok-b').catch((e) => e)) as ImportRequestError;
  assert.equal(malformed.malformed, true);
});

test('AC-COM-04-10b: the template is fetched with the token; failure keeps the correlation id', async () => {
  const seen = stubFetch(
    () =>
      new Response('branch_code,branch_name\n', {
        status: 200,
        headers: { 'Content-Type': 'text/csv' },
      })
  );
  const blob = await fetchBranchTemplate('tok-c');
  assert.equal(await blob.text(), 'branch_code,branch_name\n');
  assert.match(seen[0], /\/api\/v1\/imports\/templates\/branches\?format=csv Bearer tok-c$/);
  stubFetch(() => json(503, errorBody('UNAVAILABLE', 'c-tpl')));
  const error = (await fetchBranchTemplate('tok-c').catch((e) => e)) as ImportRequestError;
  assert.equal(error.correlationId, 'c-tpl');
  const text = historyErrorMessage(error, 'tải được tệp mẫu');
  assert.match(text, /HTTP 503/);
  assert.ok(!text.includes('SERVER_SECRET_TEXT'));
  stubFetch(() => {
    throw new TypeError('offline');
  });
  const offline = (await fetchBranchTemplate('tok-c').catch((e) => e)) as ImportRequestError;
  assert.equal(offline.status, undefined);
  assert.match(historyErrorMessage(offline, 'tải được tệp mẫu'), /Không kết nối/);
});

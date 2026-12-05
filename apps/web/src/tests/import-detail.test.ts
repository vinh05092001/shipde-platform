import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ImportSummary } from '@shipde/contracts';
import {
  decodeImportDetail,
  decodeRowPage,
  detailErrorMessage,
  detailNote,
  fetchImportDetail,
  fetchImportRows,
  ISSUE_MESSAGE_MAX,
  latestOnly,
  rowsQuery,
} from '@/features/imports/detail-api';
import type { ImportRequestError } from '@/features/imports/import-state';

// FEAT-COM-04 Slice B1c (AC-COM-04-10d, AC-COM-04-10e): detail decoding and row results.
const ID = '11111111-1111-4111-8111-111111111111';
const HASH = 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0';
const SUMMARY: ImportSummary = {
  id: ID,
  merchant_id: '22222222-2222-4222-8222-222222222222',
  template_type: 'branches',
  file_name: 'chi-nhanh.csv',
  file_size: 1024,
  file_hash: HASH,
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
const OLDER = { ...SUMMARY, id: '11111111-1111-4111-8111-111111111110', revision: 1 };
const detail = (overrides: Record<string, unknown> = {}) => ({
  success: true,
  data: {
    import: SUMMARY,
    mapping: [],
    preview_rows: [],
    revisions: [SUMMARY, OLDER],
    ...overrides,
  },
  meta: { correlation_id: 'c-detail' },
});
const ROW = {
  id: '33333333-3333-4333-8333-333333333333',
  import_id: ID,
  row_number: 4,
  raw_data: { code: 'RAW_SECRET_CELL' },
  normalized_data: { code: 'RAW_SECRET_CELL' },
  status: 'ERROR',
  scope_identifier: 'HN01',
  issues: [
    {
      field: 'code',
      code: 'INVALID_SCOPE_IDENTIFIER',
      message: 'Mã không hợp lệ',
      severity: 'BLOCKING',
    },
  ],
  created_at: '2026-12-02T09:31:00.000Z',
};
const rowsBody = (data: unknown[], meta: Record<string, unknown> = {}) => ({
  success: true,
  data,
  meta: { correlation_id: 'c-rows', total: data.length, page: 1, limit: 50, ...meta },
});
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function stubFetch(handler: (url: string) => Response): string[] {
  const seen: string[] = [];
  globalThis.fetch = (async (url: unknown, init: RequestInit) => {
    seen.push(`${String(url)} ${new Headers(init.headers).get('Authorization') ?? ''}`);
    return handler(String(url));
  }) as typeof fetch;
  return seen;
}

test('AC-COM-04-10d: the detail is decoded strictly with hash, times, promoted_at and revisions', () => {
  const promotedAt = '2026-12-03T10:15:00.000Z';
  const view = decodeImportDetail(
    detail({
      import: {
        ...SUMMARY,
        status: 'PROMOTED',
        promoted_at: promotedAt,
        promoted_by_user_id: 'u-1',
      },
      revisions: [
        { ...SUMMARY, status: 'PROMOTED', promoted_at: promotedAt },
        { ...OLDER, status: 'SUPERSEDED', promoted_at: '2026-12-02T10:00:00.000Z' },
      ],
    })
  );
  assert.ok(view);
  assert.equal(view.file_hash, HASH);
  assert.equal(view.updated_at, SUMMARY.updated_at);
  assert.equal(view.promoted_at, promotedAt);
  assert.equal(view.revisions[1].status, 'SUPERSEDED');
  assert.equal(view.revisions[1].promoted_at, '2026-12-02T10:00:00.000Z');
  assert.ok(!('promoted_by_user_id' in view));
  assert.deepEqual(
    view.revisions.map((r) => r.revision),
    [2, 1]
  );
  assert.equal(decodeImportDetail({ ...detail(), success: false }), null);
  assert.equal(decodeImportDetail({ ...detail(), meta: {} }), null);
  assert.equal(decodeImportDetail(detail({ preview_rows: null })), null);
  assert.equal(decodeImportDetail(detail({ import: { ...SUMMARY, file_hash: '' } })), null);
  assert.equal(
    decodeImportDetail(detail({ import: { ...SUMMARY, promoted_at: 'yesterday' } })),
    null
  );
  assert.equal(
    decodeImportDetail(detail({ import: { ...SUMMARY, promoted_by_user_id: 42 } })),
    null
  );
  assert.equal(decodeImportDetail(detail({ revisions: [{ ...OLDER, status: 'DONE' }] })), null);
  assert.equal(
    decodeImportDetail(detail({ revisions: [{ ...OLDER, promoted_at: '2026-02-30T00:00:00Z' }] })),
    null
  );
});

test('AC-COM-04-10d / Slice B1d: status notes explain BLOCKED, STAGED, PROMOTED and SUPERSEDED', () => {
  assert.match(detailNote({ status: 'BLOCKED', error_rows: 3 }), /Có 3 dòng lỗi chặn/);
  assert.match(detailNote({ status: 'VALIDATING', error_rows: 0 }), /Làm mới/);
  assert.match(
    detailNote({ status: 'STAGED', error_rows: 0, total_rows: 10, revision: 2, revisions: [] }),
    /Áp dụng phiên bản này/
  );
  assert.match(
    detailNote({
      status: 'STAGED',
      error_rows: 0,
      total_rows: 10,
      revision: 1,
      revisions: [
        { ...SUMMARY, revision: 2, promoted_at: null },
        { ...OLDER, revision: 1, promoted_at: null },
      ],
    }),
    /không còn là phiên bản mới nhất/
  );
  assert.match(detailNote({ status: 'PROMOTED', error_rows: 0 }), /đã được áp dụng/);
  assert.match(detailNote({ status: 'SUPERSEDED', error_rows: 0 }), /đã bị thay thế/);
});

test('AC-COM-04-10d: fetchImportDetail sends the token and projects errors safely', async () => {
  const seen = stubFetch(() => json(200, detail()));
  assert.equal((await fetchImportDetail('tok-d', ID)).status, 'BLOCKED');
  assert.equal(seen[0], `http://localhost:3001/api/v1/imports/${ID} Bearer tok-d`);
  stubFetch(() =>
    json(404, {
      error: { code: 'IMPORT_NOT_FOUND', message: 'SECRET' },
      meta: { correlation_id: 'c-404' },
    })
  );
  const missing = (await fetchImportDetail('tok-d', ID).catch((e) => e)) as ImportRequestError;
  assert.equal(missing.correlationId, 'c-404');
  const text = detailErrorMessage(missing, 'tải được chi tiết lượt nhập');
  assert.match(text, /Không tìm thấy/);
  assert.ok(!text.includes('SECRET'));
  stubFetch(() => json(200, { success: true, data: {}, meta: { correlation_id: 'c' } }));
  const malformed = (await fetchImportDetail('tok-d', ID).catch((e) => e)) as ImportRequestError;
  assert.equal(malformed.malformed, true);
});

test('AC-COM-04-10e: rows keep id, number, status and issues only; raw data never leaves', () => {
  const page = decodeRowPage(rowsBody([ROW], { total: 120, page: 2 }));
  assert.ok(page);
  assert.equal(page.total, 120);
  assert.equal(page.page, 2);
  assert.deepEqual(Object.keys(page.rows[0]).sort(), ['id', 'issues', 'row_number', 'status']);
  assert.deepEqual(page.rows[0].issues[0], {
    severity: 'BLOCKING',
    field: 'code',
    code: 'INVALID_SCOPE_IDENTIFIER',
    message: 'Mã không hợp lệ',
  });
  assert.ok(!JSON.stringify(page).includes('RAW_SECRET_CELL'));
  const long = decodeRowPage(
    rowsBody([{ ...ROW, issues: [{ ...ROW.issues[0], message: 'x'.repeat(1000) }] }])
  );
  assert.equal(long?.rows[0].issues[0].message.length, ISSUE_MESSAGE_MAX + 1);
  assert.equal(decodeRowPage(rowsBody([{ ...ROW, status: 'DONE' }])), null);
  assert.equal(decodeRowPage(rowsBody([{ ...ROW, issues: [{ severity: 'ERROR' }] }])), null);
  assert.equal(decodeRowPage(rowsBody([ROW], { page: 0 })), null);
  assert.equal(decodeRowPage({ ...rowsBody([ROW]), meta: { total: 1 } }), null);
});

test('AC-COM-04-10e: the rows query carries filter, page and size; errors stay safe', async () => {
  assert.equal(rowsQuery('ALL', 1), 'page=1&limit=50');
  assert.equal(rowsQuery('ERROR', 3), 'status=ERROR&page=3&limit=50');
  const seen = stubFetch(() => json(200, rowsBody([ROW])));
  assert.equal((await fetchImportRows('tok-r', ID, 'ERROR', 2)).rows.length, 1);
  assert.match(
    seen[0],
    new RegExp(`/imports/${ID}/rows\\?status=ERROR&page=2&limit=50 Bearer tok-r$`)
  );
  stubFetch(() => json(503, { error: { code: 'UNAVAILABLE' }, meta: { correlation_id: 'c-503' } }));
  const down = (await fetchImportRows('tok-r', ID, 'ALL', 1).catch((e) => e)) as ImportRequestError;
  assert.equal(down.status, 503);
  assert.match(detailErrorMessage(down, 'tải được kết quả từng dòng'), /HTTP 503/);
});

test('AC-COM-04-10e: only the latest request may update the view', () => {
  const guard = latestOnly();
  const slow = guard.next();
  const fast = guard.next();
  assert.equal(guard.isLatest(fast), true);
  assert.equal(guard.isLatest(slow), false);
  guard.cancel();
  assert.equal(guard.isLatest(fast), false);
});

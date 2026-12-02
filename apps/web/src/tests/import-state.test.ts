import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ImportStatus, type ImportSummary } from '@shipde/contracts';
import {
  downloadBranchTemplate,
  isImportRequestError,
  listBranchImportRows,
  listBranchImports,
  toImportRequestError,
  uploadBranchImport,
} from '@/features/imports/api';
import {
  arrayBufferToBase64,
  canRetryUploadError,
  createFrozenUploadCommand,
  createStaleGuard,
  getImportStatusDisplay,
  getIssueSeverityDisplay,
  getRowStatusDisplay,
  isPendingImportStatus,
  mapRequestErrorMessage,
  mapUploadErrorMessage,
  newIdempotencyKey,
  shortenHash,
  validateSelectedCsvFile,
} from '@/features/imports/import-state';
import { ForbiddenNotice, SessionExpiredNotice } from '@/features/imports/ImportFeedback';
import { ImportDetailPanel } from '@/features/imports/ImportDetailPanel';

const SAMPLE_HASH = 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0';

const SAMPLE_IMPORT: ImportSummary = {
  id: '11111111-1111-4111-8111-111111111111',
  merchant_id: '22222222-2222-4222-8222-222222222222',
  template_type: 'branches',
  file_name: 'chi-nhanh.csv',
  file_size: 1024,
  file_hash: SAMPLE_HASH,
  mime_type: 'text/csv',
  status: 'STAGED',
  revision: 2,
  total_rows: 10,
  valid_rows: 9,
  error_rows: 0,
  warning_rows: 1,
  created_at: '2026-12-02T09:30:00.000Z',
  updated_at: '2026-12-02T09:31:00.000Z',
};

test('every ImportStatus enum value maps to an explicit Vietnamese text label', () => {
  for (const status of Object.values(ImportStatus)) {
    const display = getImportStatusDisplay(status);
    assert.ok(display.label.length > 0, `Missing label for ${status}`);
    assert.notEqual(display.label, status);
  }
  assert.equal(getImportStatusDisplay('UNKNOWN_FUTURE_STATUS').label, 'Không xác định');
  assert.equal(isPendingImportStatus('UPLOADED'), true);
  assert.equal(isPendingImportStatus('VALIDATING'), true);
  assert.equal(isPendingImportStatus('STAGED'), false);
  assert.equal(isPendingImportStatus('BLOCKED'), false);
  assert.equal(getRowStatusDisplay('ERROR').label, 'Lỗi');
  assert.equal(getRowStatusDisplay('WARNING').label, 'Cảnh báo');
  assert.equal(getRowStatusDisplay('VALID').label, 'Hợp lệ');
  assert.equal(getIssueSeverityDisplay('BLOCKING').label, 'Chặn áp dụng');
  assert.equal(getIssueSeverityDisplay('WARNING').label, 'Cảnh báo');
});

test('canonical error parser keeps only safe fields and never exposes server error.message', () => {
  const err400 = toImportRequestError(400, {
    error: {
      code: 'INVALID_FILE_TYPE',
      message: 'raw server diagnostic with secret-file.exe',
      next_action: 'UPLOAD_CSV',
      fields: [{ field: 'file_name', code: 'INVALID_FILE_TYPE', message: 'echoed secret' }],
    },
    meta: { correlation_id: 'corr-400' },
  });
  assert.equal(err400.status, 400);
  assert.equal(err400.code, 'INVALID_FILE_TYPE');
  assert.equal(err400.nextAction, 'UPLOAD_CSV');
  assert.equal(err400.correlationId, 'corr-400');
  assert.deepEqual(err400.fields, [{ field: 'file_name', code: 'INVALID_FILE_TYPE' }]);
  assert.equal('message' in err400, false);

  const msg400 = mapUploadErrorMessage(err400);
  assert.doesNotMatch(msg400, /secret-file|diagnostic|echoed/);
  assert.match(msg400, /\.csv/);

  const err503 = toImportRequestError(503, {
    error: { code: 'MALWARE_SCANNER_UNAVAILABLE', message: 'clamav socket refused' },
    meta: { correlation_id: 'corr-503' },
  });
  const msg503 = mapUploadErrorMessage(err503);
  assert.doesNotMatch(msg503, /clamav/);
  assert.match(msg503, /chưa được tiếp nhận/);
  assert.equal(canRetryUploadError(err503), true);

  const err409 = toImportRequestError(409, {
    error: { code: 'IDEMPOTENCY_CONFLICT', message: 'key conflict details' },
    meta: { correlation_id: 'corr-409' },
  });
  assert.match(mapUploadErrorMessage(err409), /IDEMPOTENCY_CONFLICT/);
  assert.equal(canRetryUploadError(err409), false);

  const err403 = toImportRequestError(403, {
    error: { code: 'FORBIDDEN', message: 'missing role xyz' },
    meta: { correlation_id: 'corr-403' },
  });
  assert.match(mapRequestErrorMessage(err403, 'list'), /iam:shop_config/);
  assert.doesNotMatch(mapRequestErrorMessage(err403, 'list'), /missing role xyz/);
});

test('frozen upload command preserves identical key and body and validates CSV selection', () => {
  assert.ok(validateSelectedCsvFile({ name: 'branches.xlsx', size: 120 }));
  assert.ok(validateSelectedCsvFile({ name: 'empty.csv', size: 0 }));
  assert.equal(validateSelectedCsvFile({ name: 'branches.csv', size: 42 }), null);

  const bytes = new TextEncoder().encode('code,name\nHN01,Chi nhánh Hà Nội\n');
  const b64 = arrayBufferToBase64(bytes.buffer);
  const cmd = createFrozenUploadCommand(' branches.csv ', b64, 'idem-uuid-1');
  assert.equal(Object.isFrozen(cmd), true);
  assert.equal(Object.isFrozen(cmd.body), true);
  assert.equal(cmd.idempotencyKey, 'idem-uuid-1');
  assert.equal(cmd.body.template_type, 'branches');
  assert.equal(cmd.body.file_name, 'branches.csv');
  assert.equal(cmd.body.mime_type, 'text/csv');
  assert.equal(cmd.body.file_base64, b64);

  const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  assert.match(newIdempotencyKey(), uuidV4);

  const insecureCrypto = {
    randomUUID: undefined,
    getRandomValues: (arr: Uint8Array) => globalThis.crypto.getRandomValues(arr),
  };
  const fallbackA = newIdempotencyKey(insecureCrypto);
  const fallbackB = newIdempotencyKey(insecureCrypto);
  assert.match(fallbackA, uuidV4);
  assert.match(fallbackB, uuidV4);
  assert.notEqual(fallbackA, fallbackB);
  const zeroBits = newIdempotencyKey({ getRandomValues: (arr) => arr.fill(0) });
  assert.equal(zeroBits, '00000000-0000-4000-8000-000000000000');
  const fullBits = newIdempotencyKey({ getRandomValues: (arr) => arr.fill(0xff) });
  assert.equal(fullBits, 'ffffffff-ffff-4fff-bfff-ffffffffffff');
});

test('stale guard drops out-of-order responses and hash shortener preserves ends', () => {
  const guard = createStaleGuard();
  const first = guard.next();
  const second = guard.next();
  assert.equal(guard.isLatest(first), false);
  assert.equal(guard.isLatest(second), true);
  guard.invalidate();
  assert.equal(guard.isLatest(second), false);
  assert.equal(shortenHash(SAMPLE_HASH), 'a1b2c3d4…9abcdef0');
});

test('API client enforces status-before-body, rejects malformed 2xx, and strips row PII', async () => {
  const originalFetch = globalThis.fetch;
  try {
    // 1) Malformed 200 JSON throws ImportRequestError instead of succeeding
    globalThis.fetch = (async () =>
      new Response('not-json', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })) as typeof fetch;
    await assert.rejects(
      () => listBranchImports(),
      (err: unknown) => isImportRequestError(err) && err.malformed === true && err.status === 200
    );

    // 2) Rows client strips raw_data and normalized_data at boundary and sets cache: no-store
    let capturedInit: RequestInit | undefined;
    let capturedUrl = '';
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(input);
      capturedInit = init;
      return new Response(
        JSON.stringify({
          success: true,
          data: [
            {
              id: 'row-1',
              import_id: SAMPLE_IMPORT.id,
              row_number: 2,
              raw_data: { contact_phone: '0909888777', address_line: 'Secret Street' },
              normalized_data: { contact_phone: '0909888777' },
              status: 'ERROR',
              scope_identifier: 'BR-01',
              issues: [
                {
                  field: 'branch_code',
                  code: 'INVALID',
                  severity: 'BLOCKING',
                  message: 'Mã chi nhánh không hợp lệ',
                },
              ],
              created_at: '2026-12-02T09:31:00.000Z',
            },
          ],
          meta: { correlation_id: 'corr-rows', total: 1, page: 1, limit: 50 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;

    const rowsRes = await listBranchImportRows(SAMPLE_IMPORT.id, { status: 'ERROR', page: 1 });
    assert.equal(capturedInit?.cache, 'no-store');
    assert.match(capturedUrl, /(?:[?&])status=ERROR(?:&|$)/);
    assert.equal(rowsRes.rows.length, 1);
    assert.equal('raw_data' in rowsRes.rows[0], false);
    assert.equal('normalized_data' in rowsRes.rows[0], false);
    assert.equal(rowsRes.rows[0].scope_identifier, 'BR-01');

    // 3) Upload sends Idempotency-Key and accepts 200/202, rejecting non-200 template download
    let uploadHeaders: Record<string, string> = {};
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      uploadHeaders = (init?.headers ?? {}) as Record<string, string>;
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            import: SAMPLE_IMPORT,
            mapping: [],
            preview_rows: [],
            revisions: [SAMPLE_IMPORT],
          },
          meta: { correlation_id: 'corr-up' },
        }),
        { status: 202, headers: { 'content-type': 'application/json' } }
      );
    }) as typeof fetch;
    const cmd = createFrozenUploadCommand('chi-nhanh.csv', 'Y29kZQ==', 'idem-fixed-key');
    const uploaded = await uploadBranchImport(cmd);
    assert.equal(uploaded.status, 202);
    assert.equal(uploadHeaders['Idempotency-Key'], 'idem-fixed-key');

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          error: { code: 'TEMPLATE_ERROR', message: 'secret' },
          meta: { correlation_id: 'corr-tpl' },
        }),
        { status: 500, headers: { 'content-type': 'application/json' } }
      )) as typeof fetch;
    await assert.rejects(
      () => downloadBranchTemplate(),
      (err: unknown) =>
        isImportRequestError(err) && err.status === 500 && err.correlationId === 'corr-tpl'
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('static markup covers forbidden, unauthorized, detail hash label, and omits fake promote CTA', () => {
  const forbiddenHtml = renderToStaticMarkup(
    React.createElement(ForbiddenNotice, { correlationId: 'corr-403' })
  );
  assert.match(forbiddenHtml, /iam:shop_config/);
  assert.match(forbiddenHtml, /corr-403/);
  assert.doesNotMatch(forbiddenHtml, /Thử lại/);

  const unauthHtml = renderToStaticMarkup(
    React.createElement(SessionExpiredNotice, { correlationId: 'corr-401' })
  );
  assert.match(unauthHtml, /href="\/login"/);
  assert.match(unauthHtml, /Đăng nhập lại/);

  const detailHtml = renderToStaticMarkup(
    React.createElement(ImportDetailPanel, {
      detail: { import: SAMPLE_IMPORT, revisions: [SAMPLE_IMPORT] },
      loading: false,
      refreshing: false,
      error: null,
      onRefresh: () => {},
      onSelectRevision: () => {},
    })
  );
  assert.match(detailHtml, new RegExp(SAMPLE_HASH));
  assert.match(detailHtml, /Sẵn sàng áp dụng/);
  assert.match(detailHtml, /bản phát hành tiếp theo/);
  assert.doesNotMatch(
    detailHtml,
    /<button[^>]*>(?:[^<]*promote[^<]*|[^<]*Áp dụng[^<]*)<\/button>/i
  );
});

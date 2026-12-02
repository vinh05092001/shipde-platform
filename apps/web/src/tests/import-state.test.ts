import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ImportStatus, type ImportSummary } from '@shipde/contracts';
import {
  asImportRequestError,
  decodeImportResult,
  toImportRequestError,
  uploadBranchImport,
} from '@/features/imports/api';
import {
  IMPORT_STATUS_META,
  arrayBufferToBase64,
  createFrozenUploadCommand,
  newIdempotencyKey,
  settlesUpload,
  uploadErrorMessage,
  validateSelectedCsvFile,
} from '@/features/imports/import-state';
import { ImportResultSummary } from '@/features/imports/ImportResultSummary';

// FEAT-COM-04 Slice B1a (AC-COM-04-10c): state helpers and the API client.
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
const detail = (imp: unknown) => ({
  success: true,
  data: { import: imp, mapping: [], preview_rows: [], revisions: [imp] },
  meta: { correlation_id: 'corr-ok' },
});
const COMMAND = createFrozenUploadCommand('branches.csv', 'YQ==', 'key-1', {
  token: 'token-a',
  merchantId: 'merchant-a',
});

function stubFetch(status: number, body: unknown, seen: RequestInit[] = []) {
  globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
    seen.push(init);
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  }) as typeof fetch;
  return seen;
}

test('every ImportStatus value has a Vietnamese label and a badge class', () => {
  for (const status of Object.values(ImportStatus)) {
    assert.ok(IMPORT_STATUS_META[status].label.length > 0);
    assert.notEqual(IMPORT_STATUS_META[status].label, status);
    assert.match(IMPORT_STATUS_META[status].badge, /^badge-(ok|warn|risk|info)$/);
  }
});

test('error projection keeps only a well-formed code, field codes and correlation id', () => {
  const err = toImportRequestError(400, {
    error: {
      code: 'INVALID_FILE_TYPE',
      message: 'raw server diagnostic',
      fields: [{ field: 'file_name', code: 'INVALID_FILE_TYPE', message: 'echoed secret' }],
    },
    meta: { correlation_id: 'corr-400' },
  });
  assert.deepEqual(
    { ...err },
    {
      isImportRequestError: true,
      status: 400,
      code: 'INVALID_FILE_TYPE',
      fieldCodes: ['INVALID_FILE_TYPE'],
      correlationId: 'corr-400',
      malformed: undefined,
    }
  );
  const hostile = toImportRequestError(500, {
    error: { code: '<b>x</b>', fields: [{ code: 'lower case' }] },
    meta: { correlation_id: 'not a safe id <script>' },
  });
  assert.equal(hostile.code, undefined);
  assert.deepEqual(hostile.fieldCodes, []);
  assert.equal(hostile.correlationId, undefined);
  assert.equal(asImportRequestError(new Error('boom')).status, undefined);
  assert.equal(asImportRequestError(err), err);
});

test('only 400 and 409 settle an upload; messages never carry server text', () => {
  const at = (status: number | undefined, code?: string) =>
    toImportRequestError(status, { error: { code, message: 'SERVER_SECRET' } });
  assert.equal(settlesUpload(at(400)), true);
  assert.equal(settlesUpload(at(409, 'IDEMPOTENCY_CONFLICT')), true);
  for (const status of [undefined, 401, 403, 404, 413, 422, 429, 500, 502, 503]) {
    assert.equal(settlesUpload(at(status)), false, `status ${status} must keep the command`);
    assert.match(uploadErrorMessage(at(status)), /Thử lại/);
  }
  assert.equal(settlesUpload(toImportRequestError(202, null, true)), false);
  assert.match(uploadErrorMessage(at(400, 'INVALID_FILE_TYPE')), /\.csv/);
  assert.match(uploadErrorMessage(at(503, 'MALWARE_SCANNER_UNAVAILABLE')), /mã độc/);
  for (const status of [400, 409, 500, 503]) {
    assert.doesNotMatch(uploadErrorMessage(at(status)), /SERVER_SECRET/);
  }
});

test('frozen command keeps one key and body; the key falls back to RFC 4122 v4', () => {
  assert.ok(validateSelectedCsvFile({ name: 'branches.xlsx', size: 120 }));
  assert.ok(validateSelectedCsvFile({ name: 'empty.csv', size: 0 }));
  assert.equal(validateSelectedCsvFile({ name: 'branches.csv', size: 42 }), null);
  const text = 'code,name\nHN01,Chi nhánh Hà Nội\n';
  const b64 = arrayBufferToBase64(new TextEncoder().encode(text).buffer as ArrayBuffer);
  assert.equal(Buffer.from(b64, 'base64').toString('utf8'), text);
  const cmd = createFrozenUploadCommand(' branches.csv ', b64, 'idem-1', null);
  assert.equal(Object.isFrozen(cmd) && Object.isFrozen(cmd.body), true);
  assert.equal(Object.isFrozen(COMMAND.owner), true);
  assert.deepEqual(cmd.body, {
    template_type: 'branches',
    file_name: 'branches.csv',
    mime_type: 'text/csv',
    file_base64: b64,
  });
  const v4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const insecure = { getRandomValues: (a: Uint8Array) => globalThis.crypto.getRandomValues(a) };
  assert.match(newIdempotencyKey(), v4);
  assert.match(newIdempotencyKey(insecure), v4);
  assert.notEqual(newIdempotencyKey(insecure), newIdempotencyKey(insecure));
  assert.equal(
    newIdempotencyKey({ getRandomValues: (a) => a.fill(0xff) }),
    'ffffffff-ffff-4fff-bfff-ffffffffffff'
  );
});

test('strict decoding rejects any off-contract import summary', () => {
  assert.deepEqual(decodeImportResult({ ...SUMMARY, mapping: [] }), {
    file_name: 'chi-nhanh.csv',
    status: 'BLOCKED',
    revision: 2,
    total_rows: 10,
    valid_rows: 7,
    error_rows: 3,
    warning_rows: 0,
  });
  const broken: Array<Partial<Record<keyof ImportSummary, unknown>>> = [
    { id: 'not-a-uuid' },
    { template_type: 'warehouses' },
    { status: 'DONE' },
    { revision: 0 },
    { total_rows: -1 },
    { error_rows: 1.5 },
    { valid_rows: '7' },
    { file_name: '' },
    { updated_at: undefined },
    { created_at: 'yesterday' },
    { updated_at: '2026-12-02' },
    { created_at: '2026-02-30T09:30:00Z' },
  ];
  for (const patch of broken) {
    assert.equal(decodeImportResult({ ...SUMMARY, ...patch }), null, JSON.stringify(patch));
  }
});

test('upload sends the frozen key and body and decodes 202/200 strictly', async () => {
  const seen = stubFetch(202, detail(SUMMARY));
  const statuses: number[] = [];
  const created = await uploadBranchImport(COMMAND, (s) => statuses.push(s));
  assert.equal(created.duplicate, false);
  assert.equal(created.result.error_rows, 3);
  assert.deepEqual(statuses, [202]);
  assert.equal(new Headers(seen[0].headers).get('Idempotency-Key'), 'key-1');
  assert.equal(new Headers(seen[0].headers).get('Authorization'), 'Bearer token-a');
  assert.deepEqual(JSON.parse(String(seen[0].body)), COMMAND.body);

  stubFetch(200, detail({ ...SUMMARY, status: 'STAGED' }));
  assert.equal((await uploadBranchImport(COMMAND, () => {})).duplicate, true);

  const offContract: Array<[number, unknown]> = [
    [202, { ...detail(SUMMARY), success: false }],
    [202, { success: true, data: { import: SUMMARY }, meta: {} }],
    [202, { ...detail(SUMMARY), meta: {} }],
    [202, { ...detail(SUMMARY), meta: { correlation_id: 42 } }],
    [200, 'not json'],
    [201, detail(SUMMARY)],
  ];
  for (const [status, body] of offContract) {
    stubFetch(status, body);
    const err = await uploadBranchImport(COMMAND, () => {}).then(
      () => assert.fail('off-contract answer must be an error'),
      asImportRequestError
    );
    assert.equal(err.malformed, true, `${status} ${JSON.stringify(body)}`);
    assert.equal(err.status, status);
    assert.equal(settlesUpload(err), false);
  }
});

test('a 403 status line is reported before the body is read', async () => {
  const statuses: number[] = [];
  globalThis.fetch = (async () =>
    ({
      status: 403,
      ok: false,
      json: () => new Promise(() => {}),
    }) as unknown as Response) as typeof fetch;
  void uploadBranchImport(COMMAND, (s) => statuses.push(s));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(statuses, [403]);

  globalThis.fetch = (async () => {
    throw new TypeError('offline');
  }) as typeof fetch;
  const offline = await uploadBranchImport(COMMAND, () => {}).then(
    () => assert.fail('network failure must be an error'),
    asImportRequestError
  );
  assert.equal(offline.status, undefined);
  assert.equal(settlesUpload(offline), false);
});

test('result summary shows counts and a truthful note without a promote action', () => {
  const html = renderToStaticMarkup(
    React.createElement(ImportResultSummary, {
      result: decodeImportResult(SUMMARY)!,
      duplicate: true,
    })
  );
  assert.match(html, /Bị chặn do lỗi/);
  assert.match(html, /Có 3 dòng lỗi chặn áp dụng/);
  assert.match(html, /đã được tải lên trước đó/);
  assert.doesNotMatch(html, /<button/);
});

test('a FAILED summary tells the operator to correct the file before uploading again', () => {
  const html = renderToStaticMarkup(
    React.createElement(ImportResultSummary, {
      result: decodeImportResult({ ...SUMMARY, status: 'FAILED' })!,
      duplicate: true,
    })
  );
  assert.match(html, /Sửa nội dung tệp/);
  assert.match(html, /cùng một tệp/);
});

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import {
  allow,
  failure,
  registerLedgerHarness,
  SECRET,
  serve,
  STATEMENT_A,
  STATEMENT_B,
} from './cod-ledger-harness';
import { statementWorkbook } from './statement-evidence-xlsx.fixture';
import { addLocationStyles } from './location-list-layout';

const PATH = `/api/v1/carrier-statements/${STATEMENT_A}/attachments`;
const MATCH = new RegExp(`^http://cod-ledger[.]test${PATH}(?:[/?]|$)`);
const uploadPath = '/api/v1/attachments/upload';
const statementRoutes = new RegExp(`^http://cod-ledger[.]test(?:${PATH}(?:[/?]|$)|${uploadPath}$)`);
const CONTENT = 'Mã vận đơn,Phí\r\nGHN-1,3000\r\n';
const CHECKSUM = createHash('sha256').update(CONTENT).digest('hex');
const first = {
  id: 'aaaaaaaa-0000-4000-8000-000000000011',
  merchant_id: 'm1',
  file_name: 'bang-ke-goc.csv',
  file_size: Buffer.byteLength(CONTENT),
  mime_type: 'text/csv',
  checksum_sha256: CHECKSUM,
  storage_key: 'private/fixture.csv',
  entity_type: 'STATEMENT',
  entity_id: STATEMENT_A,
  branch_id: null,
  warehouse_id: null,
  uploaded_by: 'fixture',
  status: 'ACTIVE',
  retention_days: 90,
  expires_at: null,
  metadata: { scan_status: 'CLEAN' },
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
};
const pending = {
  ...first,
  id: 'aaaaaaaa-0000-4000-8000-000000000012',
  file_name: 'anh-dang-kiem-tra.png',
  mime_type: 'image/png',
  metadata: { scan_status: 'PENDING' },
};
const list = (data: unknown[], page: number, total = data.length) => ({
  json: { success: true, data, meta: { correlation_id: 'corr-list', total, page, page_size: 10 } },
});

registerLedgerHarness(`import React from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider } from './src/context/AuthContext';
import { StatementEvidencePage } from './src/features/statement-evidence/StatementEvidencePage';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/statements/${STATEMENT_A}');
  createRoot(document.getElementById('root')).render(
    <AuthProvider><div id="shell-content"><StatementEvidencePage statementId="${STATEMENT_A}" /></div></AuthProvider>
  );
};`);

test.beforeEach(async ({ page }) => {
  await addLocationStyles(page);
});

test('lists only this statement, preserves exact downloaded CSV bytes, and pages by keyboard', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const seen = await serve(
    page,
    (url) => {
      if (url.pathname.endsWith('/download')) {
        expect(url.pathname).toBe(`${PATH}/${first.id}/download`);
        return {
          body: CONTENT,
          contentType: 'text/csv; charset=utf-8',
          headers: {
            'content-disposition': 'attachment; filename="bang-ke-goc.csv"',
            'x-checksum-sha256': CHECKSUM,
          },
        };
      }
      expect(url.pathname).toBe(PATH);
      const currentPage = Number(url.searchParams.get('page'));
      return list(currentPage === 1 ? [first, pending] : [], currentPage, 11);
    },
    { match: MATCH }
  );
  await expect(page.getByRole('heading', { name: 'Tệp đính kèm bảng kê' })).toBeVisible();
  const files = page.getByRole('region', { name: 'Danh sách tệp' });
  await expect(files.getByText('11 tệp đính kèm trong bảng kê.')).toBeVisible();
  const upload = page.getByRole('region', { name: 'Thêm tệp đính kèm' });
  await expect(upload.getByRole('button', { name: 'Tải tệp lên' })).toBeVisible();
  await expect(files.getByText('Được phép tải', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Về tìm kiếm' })).toHaveAttribute('href', '/search');
  const row = files.getByRole('row').filter({ hasText: first.file_name });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.getByRole('main')).toHaveCSS('padding-left', width === 390 ? '16px' : '24px');
    await expect(row).toHaveCSS('display', width === 390 ? 'grid' : 'table-row');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  }
  await expect(page.getByText('Chưa được phép tải')).toBeVisible();
  await expect(page.getByRole('button', { name: /Tải tệp anh-dang-kiem-tra/ })).toHaveCount(0);
  await expect(page.getByText(first.storage_key)).toHaveCount(0);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Tải tệp bang-ke-goc.csv' }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(first.file_name);
  expect(await readFile(await file.path(), 'utf8')).toBe(CONTENT);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  await page.getByRole('button', { name: 'Trang sau' }).press('Enter');
  await expect(page.getByText('Không có tệp ở trang này.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Danh sách tệp' })).toBeFocused();
  expect(
    seen.filter((url) => url.pathname === PATH).map((url) => url.searchParams.get('page'))
  ).toEqual(['1', '2']);
});

test('hides a well-formed response for another statement and retries with the same scope', async ({
  page,
}) => {
  let reads = 0;
  await serve(page, () => list(++reads === 1 ? [{ ...first, entity_id: STATEMENT_B }] : [], 1), {
    match: MATCH,
  });
  await expect(page.getByRole('alert')).toContainText('Chưa nhận được dữ liệu tệp');
  await expect(page.getByText(first.file_name)).toHaveCount(0);
  await page.getByRole('button', { name: 'Thử tải lại danh sách tệp' }).click();
  await expect(page.getByText('Chưa có tệp đính kèm.')).toBeVisible();
  await page.getByRole('link', { name: 'Chọn tệp đính kèm' }).press('Enter');
  await expect(page.getByLabel('Tệp đính kèm (CSV, XLSX, PNG, JPEG, WebP)')).toBeFocused();
  expect(reads).toBe(2);
});

test('clears rendered files when a download is forbidden without disclosing server text', async ({
  page,
}) => {
  allow(page, 403);
  await serve(
    page,
    (url) => (url.pathname.endsWith('/download') ? failure(403, 'FORBIDDEN') : list([first], 1)),
    { match: MATCH }
  );
  await page.getByRole('button', { name: 'Tải tệp bang-ke-goc.csv' }).click();
  await expect(page.getByRole('alert')).toContainText('Bạn không có quyền xem tệp');
  await expect(page.getByText(first.file_name)).toHaveCount(0);
  await expect(page.getByText(SECRET)).toHaveCount(0);
  const reference = page.getByText('corr-403', { exact: true });
  await expect(reference).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật').click();
  await expect(reference).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('uploads a UTF-8 statement CSV and reuses the same request after an ambiguous response', async ({
  page,
}) => {
  const attempts: { key: string | undefined; body: string | null }[] = [];
  allow(page, 503);
  await page.setViewportSize({ width: 390, height: 844 });
  await serve(
    page,
    (url, route) => {
      if (url.pathname !== uploadPath) return list(attempts.length === 2 ? [first] : [], 1);
      expect(route.request().method()).toBe('POST');
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({
        entity_type: 'STATEMENT',
        entity_id: STATEMENT_A,
        file_name: first.file_name,
        mime_type: 'text/csv',
      });
      expect(body).not.toHaveProperty('merchant_id');
      expect(Buffer.from(body.content_base64, 'base64').toString('utf8')).toBe(CONTENT);
      attempts.push({
        key: route.request().headers()['idempotency-key'],
        body: route.request().postData(),
      });
      if (attempts.length === 1) return failure(503, 'STORAGE_UNAVAILABLE');
      return {
        status: 201,
        json: { success: true, data: first, meta: { correlation_id: 'corr-upload' } },
      };
    },
    { match: statementRoutes }
  );

  const input = page.getByLabel('Tệp đính kèm (CSV, XLSX, PNG, JPEG, WebP)');
  await input.setInputFiles({
    name: first.file_name,
    mimeType: 'text/csv',
    buffer: Buffer.from(CONTENT),
  });
  await page.getByRole('button', { name: 'Tải tệp lên' }).click();
  await expect(page.getByRole('alert')).toContainText('Chưa rõ tệp đã được lưu');
  await expect(page.getByText('corr-503', { exact: true })).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật').click();
  await expect(page.getByText('corr-503', { exact: true })).toBeVisible();
  await expect(input).toBeDisabled();
  await page.getByRole('button', { name: 'Gửi lại đúng tệp này' }).press('Enter');
  await expect(page.getByText('Đã lưu tệp', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Tải tệp bang-ke-goc.csv' })).toBeVisible();
  expect(attempts).toHaveLength(2);
  expect(attempts[0].key).toMatch(/^[0-9a-f]{32}$/);
  expect(attempts[1]).toEqual(attempts[0]);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('removes the file list and upload controls when current statement access is denied', async ({
  page,
}) => {
  allow(page, 403);
  await serve(
    page,
    (url) => (url.pathname === uploadPath ? failure(403, 'SCOPE_FORBIDDEN') : list([first], 1)),
    { match: statementRoutes }
  );
  const input = page.getByLabel('Tệp đính kèm (CSV, XLSX, PNG, JPEG, WebP)');
  await input.setInputFiles({
    name: 'tep-moi.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(CONTENT),
  });
  await page.getByRole('button', { name: 'Tải tệp lên' }).click();
  await expect(page.getByRole('alert')).toContainText('Bạn không có quyền xem tệp');
  await expect(page.getByText(first.file_name)).toHaveCount(0);
  await expect(input).toHaveCount(0);
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('AC-COM-06-43 uploads and downloads the same statement workbook by keyboard', async ({
  page,
}) => {
  const workbook = {
    ...first,
    file_name: 'bang-ke.xlsx',
    mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    file_size: statementWorkbook.length,
    checksum_sha256: createHash('sha256').update(statementWorkbook).digest('hex'),
  };
  let uploaded = false;
  await page.setViewportSize({ width: 390, height: 844 });
  await serve(
    page,
    (url, route) => {
      if (url.pathname.endsWith('/download')) {
        expect(url.pathname).toBe(`${PATH}/${workbook.id}/download`);
        return {
          body: statementWorkbook,
          contentType: workbook.mime_type,
          headers: {
            'content-disposition': 'attachment; filename="bang-ke.xlsx"',
            'x-checksum-sha256': workbook.checksum_sha256,
          },
        };
      }
      if (url.pathname !== uploadPath) return list(uploaded ? [workbook] : [], 1);
      expect(route.request().method()).toBe('POST');
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({
        entity_type: 'STATEMENT',
        entity_id: STATEMENT_A,
        file_name: workbook.file_name,
        mime_type: workbook.mime_type,
      });
      expect(Buffer.from(body.content_base64, 'base64')).toEqual(statementWorkbook);
      uploaded = true;
      return {
        status: 201,
        json: { success: true, data: workbook, meta: { correlation_id: 'corr-xlsx' } },
      };
    },
    { match: statementRoutes }
  );
  const input = page.getByLabel('Tệp đính kèm (CSV, XLSX, PNG, JPEG, WebP)');
  await expect(input).toHaveAttribute('accept', /[.]xlsx/);
  await input.setInputFiles({
    name: workbook.file_name,
    mimeType: workbook.mime_type,
    buffer: statementWorkbook,
  });
  await page.getByRole('button', { name: 'Tải tệp lên' }).press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Đã lưu tệp' })).toContainText(
    'bang-ke.xlsx'
  );
  const event = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Tải tệp bang-ke.xlsx' }).press('Enter');
  const download = await event;
  expect(download.suggestedFilename()).toBe(workbook.file_name);
  expect(await readFile(await download.path())).toEqual(statementWorkbook);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

const csv = { name: first.file_name, mimeType: 'text/csv', buffer: Buffer.from(CONTENT) };

test('revoked statement hides files and cancels older reads before rechecking a rejected XLSX', async ({
  page,
}) => {
  allow(page, 400, 404);
  let reads = 0;
  let uploads = 0;
  const stale = Promise.withResolvers<void>();
  const recheck = Promise.withResolvers<void>();
  const seen = await serve(
    page,
    async (url) => {
      if (url.pathname === uploadPath) {
        if (++uploads === 2) return failure(400, 'VALIDATION_ERROR');
        return {
          status: 201,
          json: { success: true, data: first, meta: { correlation_id: 'corr-upload' } },
        };
      }
      if (url.pathname.endsWith('/download')) {
        await stale.promise;
        return {
          body: CONTENT,
          contentType: 'text/csv',
          headers: {
            'x-checksum-sha256': CHECKSUM,
            'content-disposition': 'attachment; filename="bang-ke-goc.csv"',
          },
        };
      }
      expect(url.pathname).toBe(PATH);
      const pageRead = ++reads;
      if (pageRead === 2) await stale.promise; // Background refresh after the first successful upload.
      if (pageRead === 3) {
        await recheck.promise;
        return failure(404, 'RESOURCE_NOT_FOUND');
      }
      return list([first], 1);
    },
    { match: statementRoutes }
  );
  const input = page.getByLabel('Tệp đính kèm (CSV, XLSX, PNG, JPEG, WebP)');
  const submit = page.getByRole('button', { name: 'Tải tệp lên' });
  const downloads: string[] = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  await expect(input).toBeVisible();
  // Deliver the two older GET responses even after cancellation to exercise the consumer guards.
  await page.evaluate(() => {
    const fetch = window.fetch.bind(window);
    let gets = 0;
    window.fetch = (url, options) => {
      if (options?.method === 'GET' && ++gets <= 2) {
        return fetch(url, { ...options, signal: undefined });
      }
      return fetch(url, options);
    };
  });
  await input.setInputFiles(csv);
  await submit.click();
  await expect.poll(() => reads).toBe(2);
  await page.getByRole('button', { name: `Tải tệp ${first.file_name}` }).click();
  await expect.poll(() => seen.some((url) => url.pathname.endsWith('/download'))).toBe(true);
  const name = 'thu-lai.xlsx';
  await input.setInputFiles({
    name,
    mimeType: 'application/octet-stream',
    buffer: statementWorkbook,
  });
  await submit.click();
  try {
    await expect.poll(() => reads).toBe(3);
    await expect(page.getByText(first.file_name, { exact: false })).toHaveCount(0);
    await expect(page.getByText(name)).toHaveCount(0);
    await expect(input).toHaveCount(0);
    const finished = Promise.all([
      page.waitForEvent('requestfinished', (req) => new URL(req.url()).pathname === PATH),
      page.waitForEvent('requestfinished', (req) => req.url().endsWith('/download')),
    ]);
    stale.resolve();
    await finished;
    await expect(page.getByRole('status')).toContainText('Đang tải tệp đính kèm');
  } finally {
    stale.resolve();
    recheck.resolve();
  }
  await expect(page.getByRole('alert')).toContainText('Không tìm thấy bảng kê');
  expect(downloads).toEqual([]);
  await expect(submit).toHaveCount(0);
  await expect(page.getByText(first.file_name)).toHaveCount(0);
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('authorized statement can replace malformed CSV after the same validation refusal', async ({
  page,
}) => {
  allow(page, 400);
  const recheck = Promise.withResolvers<void>();
  const keys: string[] = [];
  let reads = 0;
  await serve(
    page,
    async (url, route) => {
      if (url.pathname === uploadPath) {
        keys.push(route.request().headers()['idempotency-key']);
        if (keys.length === 1) return failure(400, 'VALIDATION_ERROR');
        expect(route.request().postDataJSON().content_base64).toBe(csv.buffer.toString('base64'));
        return {
          status: 201,
          json: { success: true, data: first, meta: { correlation_id: 'corr-upload' } },
        };
      }
      expect(url.pathname).toBe(PATH);
      if (++reads === 2) await recheck.promise;
      return list(reads === 2 ? [] : [first], 1);
    },
    { match: statementRoutes }
  );
  const input = page.getByLabel('Tệp đính kèm (CSV, XLSX, PNG, JPEG, WebP)');
  const submit = page.getByRole('button', { name: 'Tải tệp lên' });
  await input.setInputFiles({ ...csv, name: 'loi.csv', buffer: Buffer.from('a,b\n"unterminated') });
  await submit.click();
  try {
    await expect.poll(() => reads).toBe(2);
    await expect(page.getByText(first.file_name)).toHaveCount(0);
    await expect(input).toHaveCount(0);
  } finally {
    recheck.resolve();
  }
  await expect(page.getByText('Chưa có tệp đính kèm.')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Chọn lại tệp');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await expect(input).toHaveValue('');
  await input.setInputFiles(csv);
  await submit.press('Enter');
  await expect(page.getByText('Đã lưu tệp', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: `Tải tệp ${first.file_name}` })).toBeVisible();
  expect(new Set(keys).size).toBe(2);
});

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

const PATH = `/api/v1/carrier-statements/${STATEMENT_A}/attachments`;
const MATCH = new RegExp(`^http://cod-ledger[.]test${PATH}(?:[/?]|$)`);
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
    React.createElement(AuthProvider, null, React.createElement(StatementEvidencePage, { statementId: '${STATEMENT_A}' }))
  );
};`);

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
});

test('uploads a UTF-8 statement CSV and reuses the same request after an ambiguous response', async ({
  page,
}) => {
  const uploadPath = '/api/v1/attachments/upload';
  const routes = new RegExp(`^http://cod-ledger[.]test(?:${PATH}(?:[/?]|$)|${uploadPath}$)`);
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
    { match: routes }
  );

  const input = page.getByLabel('Tệp đính kèm (CSV, PNG, JPEG, WebP)');
  await input.setInputFiles({
    name: first.file_name,
    mimeType: 'text/csv',
    buffer: Buffer.from(CONTENT),
  });
  await page.getByRole('button', { name: 'Tải tệp lên' }).click();
  await expect(page.getByRole('alert')).toContainText('Chưa rõ tệp đã được lưu');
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
  const uploadPath = '/api/v1/attachments/upload';
  allow(page, 403);
  await serve(
    page,
    (url) => (url.pathname === uploadPath ? failure(403, 'SCOPE_FORBIDDEN') : list([first], 1)),
    { match: new RegExp(`^http://cod-ledger[.]test(?:${PATH}(?:[/?]|$)|${uploadPath}$)`) }
  );
  const input = page.getByLabel('Tệp đính kèm (CSV, PNG, JPEG, WebP)');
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

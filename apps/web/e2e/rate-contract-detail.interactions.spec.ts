import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const DOC_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const UPLOADER_ID = '33333333-3333-4333-8333-333333333333';
const CHECKSUM = 'b'.repeat(64);

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { RateContractDocumentDetailPanel } from './src/features/rate-contracts/RateContractDocumentDetailPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = (path = '/reconciliation/rates/documents/${DOC_ID}') => {
  window.history.replaceState({}, '', path);
  const documentId = path.split('/').at(-1);
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        AppShell,
        { defaultOpen: true },
        React.createElement(RateContractDocumentDetailPanel, { documentId })
      )
    )
  );
};`;

registerLedgerHarness(APP);

let styles: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const tailwind = require('@tailwindcss/postcss');
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  const from = resolve('src/app/globals.css');
  const source = readFileSync(from, 'utf8').replace(/^@import url\([^)]*\);/m, '');
  styles = (await postcss([tailwind({ base: process.cwd() })]).process(source, { from })).css;
});

const API_MATCH = /\/api\/v1\/rate-contract-documents\//;

test('renders contract document detail, SHA-256 checksum, scan status, and passes axe', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addStyleTag({ content: styles });
  const seen = await serve(
    page,
    () => ({
      status: 200,
      json: {
        data: {
          id: DOC_ID,
          carrier_account_id: ACCOUNT_ID,
          title: 'Hợp đồng GHN 2026',
          version: '2026-Q4',
          effective_from: '2026-10-01',
          effective_to: '2027-09-30',
          status: 'DRAFT',
          file: {
            file_name: 'ghn-2026.pdf',
            mime_type: 'application/pdf',
            size_bytes: 204800,
            checksum_sha256: CHECKSUM,
            scan_status: 'HEURISTIC_PASSED',
          },
          uploaded_by: UPLOADER_ID,
          created_at: '2026-12-05T08:00:00Z',
        },
        meta: { correlation_id: 'corr-doc-detail-1' },
      },
    }),
    { match: API_MATCH }
  );

  const detail = page.getByTestId('rate-contract-detail-card');
  const scanBadge = page.getByTestId('rate-contract-scan-status');
  await expect(detail).toBeVisible();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Chi tiết tài liệu hợp đồng cước' })
  ).toHaveCount(1);
  await expect(detail.getByRole('heading', { name: 'Hợp đồng GHN 2026' })).toBeVisible();
  await expect(detail.getByText('Bản nháp', { exact: true })).toBeVisible();
  await expect(detail).toContainText('2026-Q4');
  await expect(page.getByText('ghn-2026.pdf', { exact: true })).toBeVisible();
  await expect(page.getByText('PDF · 200.0 KB', { exact: true })).toBeVisible();
  await expect(page.getByTestId('rate-contract-checksum')).toHaveText(CHECKSUM);
  await expect(scanBadge).toHaveText('Đã qua kiểm tra sơ bộ');
  await expect(page.locator('main')).not.toContainText(/HEURISTIC_PASSED|\bDRAFT\b/);
  await expect(page.getByText(/chưa thể tải xuống/)).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Soạn phiên bản biểu giá từ hợp đồng' })
  ).toHaveAttribute('href', '/reconciliation/rates/versions/new');
  expect(seen.map((url) => url.pathname)).toEqual([`/api/v1/rate-contract-documents/${DOC_ID}`]);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.setViewportSize({ width: 390, height: 844 });
  const references = [DOC_ID, ACCOUNT_ID, UPLOADER_ID, 'corr-doc-detail-1'];
  for (const reference of references) {
    await expect(detail.getByText(reference, { exact: true })).toBeHidden();
  }
  const technicalDetails = detail.getByText('Chi tiết kỹ thuật', { exact: true });
  await technicalDetails.focus();
  await page.keyboard.press('Enter');
  for (const reference of references) {
    await expect(detail.getByText(reference, { exact: true })).toBeVisible();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('handles 404, 403, and 401 safely without echoing raw server text', async ({ page }) => {
  allow(page, 404);
  allow(page, 403);
  allow(page, 401);
  let call = 0;
  await serve(
    page,
    () => {
      call += 1;
      if (call === 1) return failure(404, 'RATE_CONTRACT_DOCUMENT_NOT_FOUND');
      if (call === 2) return failure(403, 'FORBIDDEN');
      return failure(401, 'SESSION_INVALID');
    },
    { match: API_MATCH }
  );

  const missing = page.getByTestId('rate-contract-not-found');
  await expect(missing).toBeVisible();
  await expect(missing.getByText('corr-404', { exact: true })).toBeHidden();
  await missing.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(missing.getByText('corr-404', { exact: true })).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);

  await page.getByRole('button', { name: 'Tải lại' }).click();
  await expect(
    page.getByText('Bạn không có quyền xem tài liệu hợp đồng cước vận chuyển.')
  ).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);

  await page.getByRole('button', { name: 'Tải lại' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('rejects an invalid document reference locally and offers the list', async ({ page }) => {
  const seen = await serve(page, () => failure(404, 'RATE_CONTRACT_DOCUMENT_NOT_FOUND'), {
    match: API_MATCH,
    at: '/reconciliation/rates/documents/invalid',
  });
  const invalid = page.getByTestId('rate-contract-invalid-id');
  await expect(invalid).toContainText('Hãy mở lại tài liệu từ danh sách hợp đồng cước.');
  await expect(invalid).not.toContainText('UUID');
  await expect(page.getByRole('button', { name: 'Tải lại' })).toHaveCount(0);
  await expect(
    page.getByRole('link', { name: 'Danh sách tài liệu hợp đồng cước' })
  ).toHaveAttribute('href', '/reconciliation/rates/documents');
  expect(seen).toHaveLength(0);
});

test('a service error offers retry without exposing the support code until requested', async ({
  page,
}) => {
  allow(page, 503, 404);
  let attempt = 0;
  const seen = await serve(
    page,
    () =>
      ++attempt === 1
        ? failure(503, 'SERVICE_UNAVAILABLE')
        : failure(404, 'RATE_CONTRACT_DOCUMENT_NOT_FOUND'),
    { match: API_MATCH }
  );

  const error = page.getByTestId('state-error');
  await expect(error.getByRole('heading')).toHaveText('Không tải được chi tiết tài liệu hợp đồng');
  await expect(error.getByText('corr-503', { exact: true })).toBeHidden();
  await error.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(error.getByText('corr-503', { exact: true })).toBeVisible();
  await expect(error).not.toContainText(SECRET);
  await error.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('rate-contract-not-found')).toBeVisible();
  expect(seen.map((url) => url.pathname)).toEqual(
    Array(2).fill(`/api/v1/rate-contract-documents/${DOC_ID}`)
  );
});

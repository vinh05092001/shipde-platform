import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { RATE_CONTRACT_DOCUMENTS_PATH } from '../src/features/rate-contracts/rate-contracts-api';
import {
  allow,
  failure,
  registerLedgerHarness,
  SECRET,
  serve,
  serveAccountOptions,
} from './cod-ledger-harness';

const ACC_ID = '22222222-2222-4222-8222-222222222222';
const DOC_1_ID = '11111111-1111-4111-8111-111111111111';
const DOC_2_ID = '44444444-4444-4444-8444-444444444444';
const USER_ID = '33333333-3333-4333-8333-333333333333';

const options = {
  list: `${RATE_CONTRACT_DOCUMENTS_PATH}*`,
  at: '/reconciliation/rates/documents',
};

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import RateContractDocumentsPage from './src/app/reconciliation/rates/documents/page';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><RateContractDocumentsPage /></AppShell></AuthProvider>);
  };
`);

function makeDoc(id: string, title: string, version: string) {
  return {
    id,
    carrier_account_id: ACC_ID,
    title,
    version,
    effective_from: '2026-12-01',
    effective_to: null,
    status: 'DRAFT',
    file: {
      file_name: `${version}.pdf`,
      mime_type: 'application/pdf',
      size_bytes: 1200,
      checksum_sha256: 'b'.repeat(64),
      scan_status: 'HEURISTIC_PASSED',
    },
    uploaded_by: USER_ID,
    created_at: '2026-12-05T10:00:00.000Z',
  };
}

test('lists contract documents, uploads PDF with Idempotency-Key, refreshes and passes a11y', async ({
  page,
}) => {
  const docs = [makeDoc(DOC_1_ID, 'Hợp đồng GHN 2026', '2026-v1')];
  const posts: { key: string | undefined; body: Record<string, unknown> }[] = [];

  await serveAccountOptions(page, [ACC_ID]);
  await serve(
    page,
    (_url, route) => {
      const req = route.request();
      if (req.method() === 'GET') {
        return {
          status: 200,
          json: {
            data: docs,
            meta: { correlation_id: 'corr-rate-list', page: 1, page_size: 25 },
          },
        };
      }
      if (req.method() === 'POST') {
        const body = req.postDataJSON() as Record<string, unknown>;
        posts.push({ key: req.headers()['idempotency-key'], body });
        const created = makeDoc(DOC_2_ID, String(body.title), String(body.version));
        docs.unshift(created);
        return {
          status: 201,
          json: { data: created, meta: { correlation_id: 'corr-rate-post' } },
        };
      }
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    options
  );

  await expect(
    page.getByRole('heading', { name: 'Tài liệu hợp đồng cước vận chuyển' })
  ).toBeVisible();
  await expect(page.getByText('Hợp đồng GHN 2026')).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByLabel(/Tài khoản vận chuyển/).selectOption(ACC_ID);
  await page.getByLabel(/Tên hợp đồng/).fill('Phụ lục GHN Q4');
  await page.getByLabel(/Nhãn phiên bản/).fill('2026-Q4');
  await page.getByLabel(/Tệp hợp đồng PDF/).setInputFiles({
    name: 'ghn-q4.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF'),
  });

  await page.getByRole('button', { name: 'Đăng ký hợp đồng nguồn' }).click();
  await expect(page.getByTestId('rate-contract-feedback-success')).toContainText('2026-Q4');
  await expect(page.getByText('Phụ lục GHN Q4', { exact: true })).toBeVisible();
  expect(posts.length).toBe(1);
  expect(posts[0]?.key?.length).toBeGreaterThanOrEqual(16);
  expect(posts[0]?.body.file_name).toBe('ghn-q4.pdf');
});

test('surfaces 409 CONTRACT_VERSION_EXISTS without leaking raw server text', async ({ page }) => {
  allow(page, 409);
  await serveAccountOptions(page, [ACC_ID]);
  await serve(
    page,
    (_url, route) => {
      if (route.request().method() === 'GET') {
        return {
          status: 200,
          json: {
            data: [],
            meta: { correlation_id: 'corr-rate-empty', page: 1, page_size: 25 },
          },
        };
      }
      return {
        status: 409,
        json: {
          error: { code: 'CONTRACT_VERSION_EXISTS', message: SECRET, retryable: false },
          meta: { correlation_id: 'corr-rate-409' },
        },
      };
    },
    options
  );

  await page.getByLabel(/Tài khoản vận chuyển/).selectOption(ACC_ID);
  await page.getByLabel(/Tên hợp đồng/).fill('Hợp đồng trùng');
  await page.getByLabel(/Nhãn phiên bản/).fill('2026-v1');
  await page.getByLabel(/Tệp hợp đồng PDF/).setInputFiles({
    name: 'dup.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7\n%%EOF'),
  });
  await page.getByRole('button', { name: 'Đăng ký hợp đồng nguồn' }).click();

  const warn = page.getByTestId('rate-contract-feedback-warn');
  await expect(warn).toContainText('đã tồn tại');
  await expect(warn).toContainText('corr-rate-409');
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('shows ForbiddenPanel on 403 and ends session on 401', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), options);
  await expect(page.getByText(/chưa được cấp quyền xem tài liệu hợp đồng/)).toBeVisible();
  await expect(page.getByText('corr-403')).toBeVisible();
});

test('401 on list ends session cleanly', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), options);
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText('corr-401')).toBeVisible();
});

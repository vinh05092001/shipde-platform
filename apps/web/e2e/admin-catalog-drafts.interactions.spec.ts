import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const ROW_ID = '11111111-1111-4111-8111-111111111111';
const API_MATCH = /\/api\/v1\/admin\/carrier-catalog\/revisions/;

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { AdminCatalogDraftsPanel } from './src/features/admin-catalog-drafts/AdminCatalogDraftsPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState(null, '', '/admin/catalog/drafts');
  createRoot(document.getElementById('root')).render(
    <AuthProvider><AppShell defaultOpen><AdminCatalogDraftsPanel /></AppShell></AuthProvider>
  );
};`;

registerLedgerHarness(APP);

test('creates a draft catalog revision, edits a carrier row, and passes axe', async ({ page }) => {
  await serve(
    page,
    (_url, route) => {
      const req = route.request();
      if (req.method() === 'POST') {
        expect(req.postDataJSON()).toEqual({ catalog_revision: 'CATALOG-2026-12-15' });
        return {
          status: 201,
          json: {
            data: {
              catalog_revision: 'CATALOG-2026-12-15',
              source_revision: 'CATALOG-2026-10-31',
              status: 'DRAFT',
              counts: {
                carriers: 4,
                services: 12,
                statuses: 12,
                fee_components: 8,
                mappings: 32,
                unmapped_mappings: 1,
              },
            },
            meta: { correlation_id: 'corr-adm01-create' },
          },
        };
      }
      if (req.method() === 'PATCH') {
        expect(req.postDataJSON()).toEqual({ name: 'Giao Hàng Nhanh' });
        return {
          status: 200,
          json: {
            data: {
              catalog_revision: 'CATALOG-2026-12-15',
              kind: 'carriers',
              id: ROW_ID,
              values: { name: 'Giao Hàng Nhanh', is_active: true },
            },
            meta: { correlation_id: 'corr-adm01-patch' },
          },
        };
      }
      return { status: 404, json: {} };
    },
    { match: API_MATCH }
  );

  await page.getByLabel('Mã phiên bản nháp (CATALOG-YYYY-MM-DD)').fill('CATALOG-2026-12-15');
  await page.getByRole('button', { name: 'Tạo bản nháp từ bản live' }).click();
  await expect(page.getByText(/Đã tạo bản nháp CATALOG-2026-12-15/)).toBeVisible();

  await page.getByLabel('Mã dòng cần sửa').fill(ROW_ID);
  await page.getByLabel('Tên hiển thị (name)').fill('Giao Hàng Nhanh');
  await page.getByRole('button', { name: 'Lưu chỉnh sửa dòng nháp' }).click();
  await expect(page.getByText(/Đã cập nhật dòng thuộc nhóm Hãng vận chuyển/)).toBeVisible();

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows safe 403 panel for non-platform-admin users without echoing raw server text', async ({
  page,
}) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });
  await page.getByLabel('Mã phiên bản nháp (CATALOG-YYYY-MM-DD)').fill('CATALOG-2026-12-15');
  await page.getByRole('button', { name: 'Tạo bản nháp từ bản live' }).click();

  await expect(
    page.getByText('chỉ dành cho quản trị viên nền tảng', { exact: false })
  ).toBeVisible();
  await expect(page.getByText(/PLATFORM_ADMIN/)).toHaveCount(0);
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });
  await page.getByLabel('Mã phiên bản nháp (CATALOG-YYYY-MM-DD)').fill('CATALOG-2026-12-15');
  await page.getByRole('button', { name: 'Tạo bản nháp từ bản live' }).click();

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('a rejected draft code or row id marks and focuses its field without a request', async ({
  page,
}) => {
  const sent: string[] = [];
  await serve(
    page,
    (_url, route) => {
      sent.push(route.request().method());
      return { status: 404, json: {} };
    },
    { match: API_MATCH }
  );

  const create = page.getByLabel('Mã phiên bản nháp (CATALOG-YYYY-MM-DD)');
  await page.getByRole('button', { name: 'Tạo bản nháp từ bản live' }).click();
  await expect(create).toHaveAttribute('aria-invalid', 'true');
  await expect(create).toHaveAttribute('aria-describedby', 'adm01-create-error');
  await expect(page.locator('#adm01-create-error')).toHaveAttribute('role', 'alert');
  await expect(create).toBeFocused();
  await create.fill('CATALOG-2026-12-15');
  await expect(create).not.toHaveAttribute('aria-invalid', 'true');

  const revision = page.getByLabel('Mã phiên bản nháp', { exact: true });
  const rowId = page.getByLabel('Mã dòng cần sửa');
  await revision.fill('CATALOG-2026-12-15');
  await rowId.fill('not-a-uuid');
  await page.getByRole('button', { name: 'Lưu chỉnh sửa dòng nháp' }).click();
  await expect(rowId).toHaveAttribute('aria-invalid', 'true');
  await expect(rowId).toHaveAttribute('aria-describedby', 'adm01-edit-error');
  await expect(rowId).toBeFocused();
  await expect(revision).not.toHaveAttribute('aria-invalid', 'true');
  await rowId.fill(ROW_ID);
  await expect(rowId).not.toHaveAttribute('aria-invalid', 'true');
  expect(sent).toEqual([]);
});

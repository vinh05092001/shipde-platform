import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const REVISION_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const CID = '33333333-3333-4333-8333-333333333333';
const SHA = 'b'.repeat(64);

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { SourceOrderImportsPanel } from './src/features/source-order-imports/SourceOrderImportsPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/orders/source-imports');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        AppShell,
        { defaultOpen: true },
        React.createElement(SourceOrderImportsPanel)
      )
    )
  );
};`;

registerLedgerHarness(APP);

const PROFILE_DATA = {
  file_sha256: SHA,
  file_bytes: 210,
  template_version: 1,
  blocked: false,
  row_count: 2,
  valid_row_count: 1,
  warning_row_count: 1,
  error_row_count: 0,
  expected_cod_total_vnd: 550000,
  fields: [
    { field: 'source_order_id', column_present: true, filled: 2, missing: 0, invalid: 0 },
    { field: 'expected_cod_vnd', column_present: true, filled: 2, missing: 0, invalid: 0 },
    { field: 'delivered_on', column_present: true, filled: 1, missing: 1, invalid: 0 },
  ],
  issue_count: 1,
  issues: [{ row: 2, field: 'delivered_on', code: 'DATA_INCOMPLETE', severity: 'WARNING' }],
  issues_truncated: false,
};

const API_MATCH = /\/api\/v1\/imports\/source-orders/;

test('profiles text/csv without storing, stages revision with query file_name, and passes axe', async ({
  page,
}) => {
  let sawTextCsv = false;
  let sawFileNameQuery = '';
  const csv = 'source_order_id,expected_cod_vnd\nDH-1,550000';

  await serve(
    page,
    (url, route) => {
      const req = route.request();
      expect(req.postData()).toBe(csv);
      const ct = req.headers()['content-type'] ?? '';
      if (ct.startsWith('text/csv')) sawTextCsv = true;

      if (url.pathname.endsWith('/imports/source-orders/profile') && req.method() === 'POST') {
        return {
          status: 200,
          json: { data: PROFILE_DATA, meta: { correlation_id: CID } },
        };
      }
      if (url.pathname.endsWith('/imports/source-orders') && req.method() === 'POST') {
        sawFileNameQuery = url.searchParams.get('file_name') ?? '';
        return {
          status: 201,
          json: {
            data: {
              id: REVISION_ID,
              revision: 1,
              status: 'STAGED',
              file_name: sawFileNameQuery,
              file_size_bytes: 210,
              file_sha256: SHA,
              mapping_version: 1,
              normalization_version: 1,
              row_count: 2,
              valid_row_count: 1,
              warning_row_count: 1,
              error_row_count: 0,
              expected_cod_total_vnd: 550000,
              profile: PROFILE_DATA,
              created_by: USER_ID,
              created_at: '2026-12-06T02:35:00.000Z',
            },
            meta: { correlation_id: CID },
          },
        };
      }
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    { match: API_MATCH }
  );

  await expect(page.getByText('Chưa chọn tệp')).toBeVisible();
  await expect(page.getByLabel('Nội dung CSV')).toBeHidden();
  const choosing = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Chọn tệp CSV' }).press('Enter');
  await (await choosing).setFiles({
    name: 'don-hang.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  });
  await expect(page.getByText('don-hang.csv', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Nội dung CSV')).toBeHidden();
  await page.getByRole('button', { name: 'Xem trước' }).click();
  await expect(page.getByText(/550\.000\s*[₫đ]/)).toBeVisible();
  // Row issues are labelled in Vietnamese; the raw code is not shown.
  await expect(page.getByText('Dữ liệu chưa đầy đủ')).toBeVisible();
  await expect(page.getByText('DATA_INCOMPLETE')).toHaveCount(0);
  const table = page.getByRole('table');
  await expect(table.getByRole('cell', { name: 'Mã đơn nguồn' })).toBeVisible();
  await expect(table.getByRole('cell', { name: 'Tiền thu hộ dự kiến (đ)' })).toBeVisible();
  const cards = page.getByRole('list', { name: 'Độ đầy đủ từng trường chuẩn' });
  const dateCard = cards.getByRole('listitem').filter({ hasText: 'Ngày giao hàng' });
  await expect(dateCard.getByRole('heading', { name: 'Ngày giao hàng' })).toHaveCount(1);
  await expect(dateCard.locator('dd').last()).toHaveText('50%');
  await expect(page.getByRole('listitem').filter({ hasText: 'Dòng 2' })).toContainText(
    'Ngày giao hàng'
  );
  await expect(page.locator('body')).not.toContainText(
    /delivered_on|expected_cod_vnd|source_order_id|STAGED|WARNING/,
    { useInnerText: true }
  );
  expect(sawTextCsv).toBe(true);

  await page.getByRole('button', { name: 'Lưu phiên bản' }).click();
  await expect(page.getByText(/Đã lưu phiên bản #1/)).toBeVisible();
  expect(sawFileNameQuery).toBe('don-hang.csv');
  await expect(page.locator('body')).not.toContainText('STAGED');

  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await page.getByText('Dán nội dung', { exact: true }).click();
  await page.locator('#source-import-csv').fill('source_order_id,expected_cod_vnd\nDH-1,550000');
  await page.getByRole('button', { name: 'Xem trước' }).click();
  const forbidden = page.getByTestId('state-forbidden');
  await expect(forbidden.getByText('Cần quyền tạo đơn hàng để nhập đơn từ tệp.')).toBeVisible();
  await expect(forbidden.getByText('corr-403', { exact: true })).toBeHidden();
  await forbidden.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(forbidden.getByText('corr-403', { exact: true })).toBeVisible();
  await expect(page.locator('body')).not.toContainText('order:view_create');
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

for (const code of ['MISSING_COLUMN', 'UNKNOWN_COLUMN']) {
  test(`explains ${code} with Vietnamese column names and offers the CSV template`, async ({
    page,
  }) => {
    allow(page, 400);
    await serve(
      page,
      () => ({
        status: 400,
        json: {
          error: {
            code: 'VALIDATION_ERROR',
            fields: [{ field: 'content', code }],
            message: SECRET,
          },
          meta: { correlation_id: CID },
        },
      }),
      { match: API_MATCH }
    );

    await page.getByRole('button', { name: 'Xem trước' }).click();
    await expect(page.getByLabel('Nội dung CSV')).toBeFocused();
    await expect(page.getByRole('alert')).toHaveText(
      'Chọn tệp hoặc dán nội dung CSV để xem trước.'
    );
    await page.getByLabel('Nội dung CSV').fill('cot\nDH-1');
    await page.getByRole('button', { name: 'Xem trước' }).click();
    const error = page.getByTestId('state-error');
    await expect(error.getByRole('alert')).toContainText('Không thể xử lý tệp đơn hàng nguồn');
    await expect(error.getByText(CID, { exact: true })).toBeHidden();
    await expect(error).toContainText('Cột bắt buộc: Mã đơn nguồn, Tiền thu hộ dự kiến (đ)');
    if (code === 'UNKNOWN_COLUMN') await expect(error).toContainText('Ngày giao hàng');
    await expect(error).not.toContainText(
      /source_order_id|expected_cod_vnd|MISSING_COLUMN|UNKNOWN_COLUMN/
    );
    await expect(page.getByText(SECRET)).toHaveCount(0);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Tải tệp mẫu CSV' }).click();
    expect((await download).suggestedFilename()).toBe('mau-don-nguon-v1.csv');
  });
}

test('a switched-off BULK_IMPORT shows the Ship Dễ capability state, not the role text', async ({
  page,
}) => {
  allow(page, 403);
  await serve(
    page,
    () => ({
      status: 403,
      json: {
        error: { code: 'CAPABILITY_DISABLED', message: SECRET, capability: 'BULK_IMPORT' },
        meta: { correlation_id: 'corr-cap' },
      },
    }),
    { match: API_MATCH }
  );

  await page.getByText('Dán nội dung', { exact: true }).click();
  await page.locator('#source-import-csv').fill('source_order_id,expected_cod_vnd\nDH-1,550000');
  await page.getByRole('button', { name: 'Xem trước' }).click();
  await expect(page.getByTestId('state-capability-off')).toContainText('Ship Dễ đã tắt tính năng');
  await expect(page.getByTestId('state-capability-off')).toContainText('Nhập và tạo đơn hàng loạt');
  await expect(page.getByText('Cần quyền tạo đơn hàng để nhập đơn từ tệp.')).toHaveCount(0);
  await expect(page.getByText(/order:view_create/)).toHaveCount(0);
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await page.getByText('Dán nội dung', { exact: true }).click();
  await page.locator('#source-import-csv').fill('source_order_id,expected_cod_vnd\nDH-1,550000');
  await page.getByRole('button', { name: 'Xem trước' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('editing a previewed CSV requires a new preview before saving', async ({ page }) => {
  await serve(
    page,
    () => ({ status: 200, json: { data: PROFILE_DATA, meta: { correlation_id: CID } } }),
    { match: API_MATCH }
  );
  const save = page.getByRole('button', { name: /Lưu phiên bản/ });
  await expect(save).toBeDisabled();
  await page.getByText('Dán nội dung', { exact: true }).click();
  await page.locator('#source-import-csv').fill('source_order_id,expected_cod_vnd\nDH-1,550000');
  await page.getByRole('button', { name: 'Xem trước' }).click();
  await expect(save).toBeEnabled();
  await expect(page.locator('[aria-current="step"]')).toHaveText('4. Xác nhận');
  await page.locator('#source-import-csv').fill('source_order_id,expected_cod_vnd\nDH-3,1000');
  await expect(save).toBeDisabled();
  await expect(page.locator('[aria-current="step"]')).toHaveText('2. Xem trước');
  await expect(page.getByText('DATA_INCOMPLETE')).toHaveCount(0);
});

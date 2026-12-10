import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import Page from './src/app/reconciliation/settlement-thresholds/page';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = (at = '/reconciliation/settlement-thresholds') => {
  window.history.replaceState({}, '', at);
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(AppShell, { defaultOpen: true }, React.createElement(Page))
    )
  );
};`;

registerLedgerHarness(APP);

let css: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const from = resolve('src/app/globals.css');
  const tailwind = require('@tailwindcss/postcss');
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  css = (await postcss([tailwind()]).process(await readFile(from, 'utf8'), { from })).css;
});

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const DRAFT_ID = '22222222-2222-4222-8222-222222222222';
const AUTHOR_ID = '33333333-3333-4333-8333-333333333333';
const APPROVER_ID = '44444444-4444-4444-8444-444444444444';
const API_MATCH = /\/api\/v1\/policies\/settlement-thresholds/;

test('creates draft, approves draft, queries effective version, and passes axe', async ({
  page,
}) => {
  const draft = {
    id: DRAFT_ID,
    carrier_account_id: ACCOUNT_ID,
    version: 1,
    status: 'DRAFT',
    minimum_remittance_vnd: 500000,
    source_reference: 'HĐ GHN 2026 Điều 4.1',
    effective_from: '2026-12-06',
    created_by: AUTHOR_ID,
    created_at: '2026-12-05T10:00:00.000Z',
    approved_by: null as string | null,
    approved_at: null as string | null,
  };
  let items: (typeof draft)[] = [];

  await serve(
    page,
    (url, route) => {
      const method = route.request().method();
      // The API CORS policy allows X-Correlation-Id only; X-Request-Id blocked every call (P1).
      expect(route.request().headers()['x-request-id']).toBeUndefined();
      expect(route.request().headers()['x-correlation-id']).toBeTruthy();
      if (method === 'GET' && url.pathname === '/api/v1/policies/settlement-thresholds') {
        return {
          status: 200,
          json: {
            data: items,
            meta: { correlation_id: 'corr-list-1', page: 1, page_size: 50 },
          },
        };
      }
      if (method === 'POST' && url.pathname === '/api/v1/policies/settlement-thresholds') {
        expect(route.request().postDataJSON()).toEqual({
          carrier_account_id: ACCOUNT_ID,
          minimum_remittance_vnd: 500000,
          source_reference: 'HĐ GHN 2026 Điều 4.1',
          effective_from: '2026-12-06',
        });
        items = [draft];
        return { status: 201, json: { data: draft, meta: { correlation_id: 'corr-create-1' } } };
      }
      if (
        method === 'POST' &&
        url.pathname === `/api/v1/policies/settlement-thresholds/${DRAFT_ID}/approve`
      ) {
        expect(route.request().postData()).toBeNull();
        items = [
          {
            ...items[0],
            status: 'APPROVED',
            approved_by: APPROVER_ID,
            approved_at: '2026-12-05T12:00:00.000Z',
          },
        ];
        return {
          status: 200,
          json: { data: items[0], meta: { correlation_id: 'corr-approve-1' } },
        };
      }
      if (method === 'GET' && url.pathname === '/api/v1/policies/settlement-thresholds/effective') {
        return {
          status: 200,
          json: { data: items[0], meta: { correlation_id: 'corr-eff-1' } },
        };
      }
      return failure(404, 'NOT_FOUND');
    },
    { match: API_MATCH }
  );

  await page.addStyleTag({ content: css });
  const create = page.getByRole('region', { name: 'Tạo bản nháp' });
  await create.getByRole('button', { name: 'Lưu bản nháp' }).click();
  await expect(create.getByRole('alert')).toContainText(
    'Hãy chọn tài khoản hãng vận chuyển hoặc nhập mã tài khoản hợp lệ.'
  );
  await create.getByLabel('Tài khoản hãng', { exact: true }).selectOption(ACCOUNT_ID);
  await create.getByLabel('Điều khoản HĐ').fill('HĐ GHN 2026 Điều 4.1');
  await create.getByRole('button', { name: 'Lưu bản nháp' }).click();
  await expect(page.getByText(/Đã tạo bản nháp v1/)).toBeVisible();
  const versions = page.getByRole('table', { name: 'Các phiên bản ngưỡng chuyển khoản' });
  const row = versions.getByRole('row').filter({ hasText: 'HĐ GHN 2026 Điều 4.1' });
  await expect(row.getByText('Bản nháp', { exact: true })).toBeVisible();
  await expect(row.getByText('GHN · Kho 1', { exact: true })).toBeVisible();
  await expect(row).not.toContainText(ACCOUNT_ID);
  await expect(row).not.toContainText('DRAFT');
  await expect(page.getByText('HĐ GHN 2026 Điều 4.1')).toBeVisible();
  await expect(row.getByText(/500\.000\s*[₫đ]/)).toBeVisible();

  await page.getByRole('button', { name: 'Phê duyệt' }).click();
  await expect(page.getByText(/Đã phê duyệt phiên bản v1/)).toBeVisible();
  await expect(page.getByText('corr-approve-1')).toHaveCount(0);
  await expect(page.getByText('Đã khóa bất biến')).toBeVisible();
  await expect(row.getByText('Đã duyệt', { exact: true })).toBeVisible();
  await expect(row).not.toContainText('APPROVED');

  await page.getByLabel('Tài khoản tra cứu').selectOption(ACCOUNT_ID);
  await page.getByRole('button', { name: 'Tra cứu ngưỡng' }).click();
  await expect(page.getByText(/Đang áp dụng v1/)).toBeVisible();

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(row).toHaveCSS('display', width === 390 ? 'block' : 'table-row');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  }
});

test('shows safe DEC-013 self-review forbidden message without echoing server text', async ({
  page,
}) => {
  allow(page, 403);

  await serve(
    page,
    (url, route) => {
      const method = route.request().method();
      if (method === 'GET' && url.pathname === '/api/v1/policies/settlement-thresholds') {
        return {
          status: 200,
          json: {
            data: [
              {
                id: DRAFT_ID,
                carrier_account_id: ACCOUNT_ID,
                version: 1,
                status: 'DRAFT',
                minimum_remittance_vnd: 500000,
                source_reference: 'HĐ GHN 2026',
                effective_from: '2026-12-06',
                created_by: AUTHOR_ID,
                created_at: '2026-12-05T10:00:00.000Z',
                approved_by: null,
                approved_at: null,
              },
            ],
            meta: { correlation_id: 'corr-list-2', page: 1, page_size: 50 },
          },
        };
      }
      return failure(403, 'SELF_REVIEW_FORBIDDEN');
    },
    { match: API_MATCH }
  );

  await page.getByRole('button', { name: 'Phê duyệt' }).click();
  await expect(page.getByText(/Người lập bản nháp không thể tự phê duyệt/)).toBeVisible();
  const support = page.getByText('corr-403', { exact: true });
  await expect(support).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(support).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('empty list shows one line and a create action', async ({ page }) => {
  await serve(
    page,
    () => ({
      status: 200,
      json: { data: [], meta: { correlation_id: 'corr-empty', page: 1, page_size: 50 } },
    }),
    { match: API_MATCH }
  );

  const empty = page.getByTestId('thresholds-empty');
  await expect(empty).toContainText('Chưa có ngưỡng chuyển khoản.');
  await expect(empty.getByRole('link', { name: 'Tạo bản nháp' })).toBeVisible();
  await expect(page.getByText('corr-empty')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ngưỡng chuyển khoản');
});

const LIST_PATH = '/api/v1/policies/settlement-thresholds';
const threshold = {
  id: DRAFT_ID,
  carrier_account_id: ACCOUNT_ID,
  version: 1,
  status: 'APPROVED',
  minimum_remittance_vnd: 500000,
  source_reference: 'HĐ GHN 2026 Điều 4.1',
  effective_from: '2026-12-06',
  created_by: AUTHOR_ID,
  created_at: '2026-12-05T10:00:00.000Z',
  approved_by: APPROVER_ID,
  approved_at: '2026-12-05T12:00:00.000Z',
};
const listReply = (items: unknown[]) => ({
  status: 200,
  json: { data: items, meta: { correlation_id: 'corr-list', page: 1, page_size: 50 } },
});

test('the version filter is kept in the URL and restored by Back and Forward', async ({ page }) => {
  const seen = await serve(
    page,
    (url) => listReply(url.searchParams.has('carrier_account_id') ? [threshold] : []),
    { match: API_MATCH }
  );
  const filter = page.getByLabel('Lọc theo tài khoản hãng');
  await expect(page.getByTestId('thresholds-empty')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xóa bộ lọc' })).toHaveCount(0);
  await filter.selectOption(ACCOUNT_ID);
  await expect(page).toHaveURL(/\/reconciliation\/settlement-thresholds$/);
  await page.getByRole('button', { name: 'Lọc phiên bản' }).click();
  await expect(page.getByText('HĐ GHN 2026 Điều 4.1')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`\\?carrier_account_id=${ACCOUNT_ID}$`));
  await page.goBack();
  await expect(page.getByTestId('thresholds-empty')).toBeVisible();
  await expect(filter).toHaveValue('');
  await page.goForward();
  await expect(page.getByText('HĐ GHN 2026 Điều 4.1')).toBeVisible();
  await expect(filter).toHaveValue(ACCOUNT_ID);
  await page.getByRole('button', { name: 'Xóa bộ lọc' }).click();
  await expect(page.getByTestId('thresholds-empty')).toBeVisible();
  await expect(page).toHaveURL(/\/reconciliation\/settlement-thresholds$/);
  expect(
    seen
      .filter((url) => url.pathname === LIST_PATH)
      .map((url) => url.searchParams.get('carrier_account_id'))
  ).toEqual([null, ACCOUNT_ID, null, ACCOUNT_ID, null]);
});

test('a URL opens the effective lookup and drops an invalid filter, keeping other parameters', async ({
  page,
}) => {
  const seen = await serve(
    page,
    (url) =>
      url.pathname.endsWith('/effective')
        ? { status: 200, json: { data: threshold, meta: { correlation_id: 'corr-eff' } } }
        : listReply([threshold]),
    {
      match: API_MATCH,
      at: `/reconciliation/settlement-thresholds?merchant_id=other-shop&carrier_account_id=not-a-uuid&effective_account_id=${ACCOUNT_ID}&effective_on=2026-12-10`,
    }
  );
  await expect(page.getByText(/Đang áp dụng v1/)).toBeVisible();
  await expect(page.getByLabel('Tài khoản tra cứu')).toHaveValue(ACCOUNT_ID);
  await expect(page.getByLabel('Ngày áp dụng')).toHaveValue('2026-12-10');
  await expect(page.getByLabel('Lọc theo tài khoản hãng')).toHaveValue('');
  const effective = seen.filter((url) => url.pathname.endsWith('/effective'));
  expect(effective.map((url) => url.search)).toEqual([
    `?carrier_account_id=${ACCOUNT_ID}&on=2026-12-10`,
  ]);
  expect(
    seen
      .filter((url) => url.pathname === LIST_PATH)
      .map((url) => url.searchParams.has('carrier_account_id'))
  ).toEqual([false]);

  await page.getByLabel('Ngày áp dụng').fill('2026-12-20');
  await page.getByRole('button', { name: 'Tra cứu ngưỡng' }).click();
  await expect(page).toHaveURL(/merchant_id=other-shop.*effective_on=2026-12-20$/);
  await page.goBack();
  await expect(page.getByLabel('Ngày áp dụng')).toHaveValue('2026-12-10');
});

test('a version filter answered only after a retry is still written to the URL', async ({
  page,
}) => {
  allow(page, 503);
  let filtered = 0;
  await serve(
    page,
    (url) => {
      if (!url.searchParams.has('carrier_account_id')) return listReply([]);
      filtered += 1;
      return filtered === 1 ? failure(503, 'SERVICE_UNAVAILABLE') : listReply([threshold]);
    },
    { match: API_MATCH }
  );
  await expect(page.getByTestId('thresholds-empty')).toBeVisible();
  await page.getByLabel('Lọc theo tài khoản hãng').selectOption(ACCOUNT_ID);
  await page.getByRole('button', { name: 'Lọc phiên bản' }).click();
  await page.getByRole('button', { name: /Thử lại/ }).click();
  await expect(page.getByText('HĐ GHN 2026 Điều 4.1')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`\\?carrier_account_id=${ACCOUNT_ID}$`));
});

test('shows the forbidden list state with safe navigation and a collapsed reference', async ({
  page,
}) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });
  const forbidden = page.getByTestId('state-forbidden');
  await expect(forbidden.getByRole('status')).toContainText(
    'Vai trò của bạn chưa được cấp quyền xem chính sách ngưỡng chuyển khoản.'
  );
  await expect(forbidden.getByRole('link', { name: 'Về phiên bản bảng giá' })).toHaveAttribute(
    'href',
    '/reconciliation/rates/versions'
  );
  await expect(forbidden.getByRole('link', { name: 'Về trang tổng quan' })).toHaveAttribute(
    'href',
    '/dashboard'
  );
  const support = page.getByText('corr-403', { exact: true });
  await expect(support).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(support).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

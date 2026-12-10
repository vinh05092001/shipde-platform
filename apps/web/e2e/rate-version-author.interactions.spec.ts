import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const VERSION_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const API_MATCH = /\/api\/v1\/rates\/versions/;

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { RateVersionAuthorPanel } from './src/features/rate-version-author/RateVersionAuthorPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState(null, '', '/reconciliation/rates/versions/new');
  createRoot(document.getElementById('root')).render(
    <AuthProvider><AppShell defaultOpen><RateVersionAuthorPanel /></AppShell></AuthProvider>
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

test('authors a DRAFT structured rate version with brackets and extra step, shows full zone read-back, and passes axe', async ({
  page,
}) => {
  const capturedBodies: Record<string, unknown>[] = [];

  await serve(
    page,
    (_url, route) => {
      const req = route.request();
      if (req.method() === 'POST') {
        capturedBodies.push(JSON.parse(req.postData() ?? '{}') as Record<string, unknown>);
        return {
          status: 201,
          json: {
            data: {
              id: VERSION_ID,
              carrier_account_id: ACCOUNT_ID,
              service_code: 'STANDARD',
              version: 1,
              status: 'DRAFT',
              effective_from: '2026-12-06',
              effective_to: null,
              source_reference: 'Phụ lục 01 HĐ GHN-2026',
              volumetric_divisor: 5000,
              weight_rounding_step_g: 500,
              vat_rate_bps: 800,
              prices_include_vat: false,
              vat_rounding: 'HALF_UP',
              zones: [
                {
                  zone: 'INTRA_PROVINCE',
                  brackets: [
                    { up_to_g: 500, fee_vnd: 15000 },
                    { up_to_g: 1000, fee_vnd: 18000 },
                  ],
                  extra_step: { step_g: 500, fee_vnd: 2500 },
                },
              ],
              created_by: USER_ID,
              created_at: '2026-12-06T02:00:00.000Z',
              submitted_by: null,
              submitted_at: null,
              reviewed_by: null,
              reviewed_at: null,
              review_note: null,
            },
            meta: { correlation_id: 'corr-rate-201' },
          },
        };
      }
      return { status: 404, json: { error: { code: 'NOT_FOUND', message: 'nope' } } };
    },
    { match: API_MATCH }
  );

  await page.addStyleTag({ content: css });
  await expect(
    page.getByRole('heading', { level: 1, name: 'Soạn biểu giá hợp đồng có cấu trúc' })
  ).toHaveCount(1);
  const account = page.getByLabel('Tài khoản hãng', { exact: true });
  await expect(account.locator('option').nth(1)).toHaveText('GHN · Kho 1');
  await page.evaluate(() => {
    const clipboard: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          clipboard.push(value);
        },
      },
    });
    Object.assign(window, { copiedRateReferences: clipboard });
  });
  await page.getByLabel('Tài khoản hãng', { exact: true }).selectOption(ACCOUNT_ID);
  await page.getByLabel('Nguồn hợp đồng / phụ lục (bắt buộc)').fill('Phụ lục 01 HĐ GHN-2026');
  await page.getByTestId('rate-submit-draft').click();

  const result = page.getByTestId('rate-version-read-result');
  await expect(result).toBeVisible();
  for (const label of ['Bản nháp', 'Tiêu chuẩn', 'GHN · Kho 1', 'Làm tròn chuẩn', 'Nội tỉnh']) {
    await expect(result.getByText(label, { exact: true })).toBeVisible();
  }
  for (const raw of [VERSION_ID, ACCOUNT_ID, 'DRAFT', 'STANDARD', 'HALF_UP', 'INTRA_PROVINCE']) {
    await expect(result).not.toContainText(raw);
  }
  const support = result.getByText('corr-rate-201', { exact: true });
  await expect(support).toBeHidden();
  await result.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(support).toBeVisible();
  await result.getByRole('button', { name: 'Sao chép mã phiên bản' }).click();
  await expect(result.getByRole('status')).toHaveText('Đã sao chép mã phiên bản.');
  expect(
    await page.evaluate(
      () => (window as unknown as { copiedRateReferences: string[] }).copiedRateReferences
    )
  ).toEqual([VERSION_ID]);
  await expect(result.getByRole('link', { name: 'Mở tab phê duyệt' })).toHaveAttribute(
    'href',
    `/reconciliation/rates/versions?id=${VERSION_ID}`
  );
  await expect(result.getByRole('link', { name: 'Mở giả lập tính cước' })).toHaveAttribute(
    'href',
    `/reconciliation/rates/simulator?id=${VERSION_ID}`
  );
  await expect(page.getByTestId('rate-zone-summary-INTRA_PROVINCE')).toContainText('15.000');
  await expect(page.getByTestId('rate-zone-summary-INTRA_PROVINCE')).toContainText('2.500');
  expect(capturedBodies[0]?.service_code).toBe('STANDARD');
  expect(capturedBodies[0]?.vat_rate_bps).toBe(800);

  const firstBracket = result.getByRole('row').filter({ hasText: '15.000' });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(firstBracket).toHaveCSS('display', width === 390 ? 'block' : 'table-row');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  }
});

test('shows safe 403 panel on forbidden create without raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await page.getByLabel('Tài khoản hãng', { exact: true }).selectOption(ACCOUNT_ID);
  await page.getByLabel('Nguồn hợp đồng / phụ lục (bắt buộc)').fill('Phụ lục 01');
  await page.getByTestId('rate-submit-draft').click();

  const forbidden = page.getByTestId('state-forbidden');
  await expect(forbidden.getByRole('status')).toContainText(
    'Bạn cần quyền soạn biểu giá hoặc quyền xem biểu giá hợp đồng trong cửa hàng này.'
  );
  await expect(
    forbidden.getByRole('link', { name: 'Về quản lý phiên bản biểu giá' })
  ).toHaveAttribute('href', '/reconciliation/rates/versions');
  await expect(page.locator('main')).not.toContainText('reconciliation:author_rate_policy');
  await expect(page.getByText('corr-403', { exact: true })).toBeHidden();
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('handles 401 session expiry cleanly', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await page.getByLabel('Tài khoản hãng', { exact: true }).selectOption(ACCOUNT_ID);
  await page.getByLabel('Nguồn hợp đồng / phụ lục (bắt buộc)').fill('Phụ lục 01');
  await page.getByTestId('rate-submit-draft').click();

  await expect(page.getByTestId('signed-out')).toBeVisible();
});

test('a rejected draft or lookup marks and focuses the field and sends nothing', async ({
  page,
}) => {
  const seen = await serve(page, () => failure(500, 'UNEXPECTED'), { match: API_MATCH });

  await page.getByTestId('rate-submit-draft').click();
  await expect(page.getByTestId('rate-validation-errors')).toContainText(
    'Hãy chọn tài khoản hãng vận chuyển hoặc nhập mã tài khoản hợp lệ.'
  );
  const account = page.getByLabel('Tài khoản hãng', { exact: true });
  await expect(account).toHaveAttribute('aria-invalid', 'true');
  await expect(account).toHaveAttribute('aria-describedby', 'rate-validation-errors');
  await expect(account).toBeFocused();
  await account.selectOption(ACCOUNT_ID);
  await expect(account).not.toHaveAttribute('aria-invalid', 'true');

  await page.getByTestId('rate-lookup-submit').click();
  const lookup = page.getByLabel('Mã phiên bản biểu giá');
  await expect(lookup).toHaveAttribute('aria-invalid', 'true');
  await expect(lookup).toHaveAttribute('aria-describedby', 'rate-author-error');
  await expect(lookup).toBeFocused();
  expect(seen).toHaveLength(0);
});

test('translates known server validation fields without exposing raw keys or server messages', async ({
  page,
}) => {
  allow(page, 400);
  await serve(
    page,
    () => ({
      status: 400,
      json: {
        error: {
          code: 'VALIDATION_FAILED',
          message: SECRET,
          details: [
            { field: 'zones[0].brackets[1].up_to_g', code: 'NOT_ASCENDING' },
            { field: 'internal_field_name', code: 'PRIVATE_FIELD' },
          ],
        },
        meta: { correlation_id: 'corr-rate-400' },
      },
    }),
    { match: API_MATCH }
  );

  await page.getByLabel('Tài khoản hãng', { exact: true }).selectOption(ACCOUNT_ID);
  await page.getByLabel('Nguồn hợp đồng / phụ lục (bắt buộc)').fill('Phụ lục 01');
  await page.getByTestId('rate-submit-draft').click();
  const alert = page.getByTestId('rate-author-error').getByRole('alert');
  await expect(alert).toContainText('Nấc khối lượng và tiền cước');
  await expect(alert).not.toContainText(/up_to_g|internal_field_name/);
  await expect(page.locator('main')).not.toContainText(SECRET);
  const support = page.getByText('corr-rate-400', { exact: true });
  await expect(support).toBeHidden();
  await page.locator('#rate-author-error').getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(support).toBeVisible();
});

test('submits a valid lookup only on Enter and preserves the not-found state', async ({ page }) => {
  allow(page, 404);
  const requested: string[] = [];
  const seen = await serve(
    page,
    (url, route) => {
      requested.push(`${route.request().method()} ${url.pathname}`);
      return failure(404, 'NOT_FOUND');
    },
    { match: API_MATCH }
  );
  const lookup = page.getByLabel('Mã phiên bản biểu giá', { exact: true });
  await lookup.fill(VERSION_ID);
  expect(seen).toHaveLength(0);
  await lookup.press('Enter');
  const error = page.getByTestId('rate-author-error').getByRole('alert');
  await expect(error).toContainText(
    'Không tìm thấy phiên bản biểu giá trong phạm vi cửa hàng và tài khoản hãng được cấp.'
  );
  expect(requested).toEqual([`GET /api/v1/rates/versions/${VERSION_ID}`]);
  await expect(error).not.toContainText(VERSION_ID);
});

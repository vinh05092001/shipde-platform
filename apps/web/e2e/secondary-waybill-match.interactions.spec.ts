import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import {
  allow,
  failure,
  registerLedgerHarness,
  SECRET,
  serve,
  serveAccountOptions,
} from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const SHIPMENT_ID = '22222222-2222-4222-8222-222222222222';
const ORDER_ID = '33333333-3333-4333-8333-333333333333';
const CID = '44444444-4444-4444-8444-444444444444';

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { SecondaryWaybillMatchPanel } from './src/features/secondary-waybill-match/SecondaryWaybillMatchPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/waybill-matches');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        AppShell,
        { defaultOpen: true },
        React.createElement(SecondaryWaybillMatchPanel)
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

const API_MATCH = /\/api\/v1\/waybill-matches/;

test('resolves SECONDARY_EXACT match by source_order_id, shows AMBIGUOUS_CANDIDATES safely, and passes axe', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addStyleTag({ content: styles });
  const seen = await serve(
    page,
    (url) => {
      const orderId = url.searchParams.get('source_order_id');
      if (orderId === 'DH-2026-001') {
        return {
          status: 200,
          json: {
            data: {
              carrier_account_id: ACCOUNT_ID,
              normalized_waybill: 'GHNREISSUE1',
              normalization_version: 1,
              source_order_id: 'DH-2026-001',
              rule: 'SECONDARY_EXACT',
              status: 'MATCHED',
              reason: null,
              shipment: {
                id: SHIPMENT_ID,
                order_id: ORDER_ID,
                order_code: 'DH-2026-001',
                carrier_code: 'GHN',
                tracking_code: 'GHNORIG001',
                current_status: 'DELIVERED',
              },
            },
            meta: { correlation_id: CID },
          },
        };
      }
      return {
        status: 200,
        json: {
          data: {
            carrier_account_id: ACCOUNT_ID,
            normalized_waybill: 'GHNREISSUE1',
            normalization_version: 1,
            source_order_id: orderId,
            rule: orderId ? 'SECONDARY_EXACT' : 'PRIMARY_EXACT',
            status: orderId ? 'AMBIGUOUS' : 'NO_MATCH',
            reason: orderId ? 'AMBIGUOUS_CANDIDATES' : 'NO_SOURCE_ORDER_ID',
            shipment: null,
          },
          meta: { correlation_id: CID },
        },
      };
    },
    { match: API_MATCH }
  );

  const account = page.getByLabel('Tài khoản hãng vận chuyển', { exact: true });
  await expect(account.locator(`option[value="${ACCOUNT_ID}"]`)).toHaveText(
    'GHN · Kho 1 · Thực tế'
  );
  await account.selectOption(ACCOUNT_ID);
  await page.getByLabel('Mã vận đơn', { exact: true }).fill('GHNREISSUE1');
  await page.getByLabel('Mã đơn hàng nguồn (tùy chọn)', { exact: true }).fill('DH-2026-001');
  await page.getByRole('button', { name: 'Kiểm tra đối khớp' }).click();

  const result = page.getByRole('status', { name: 'Kết quả đối khớp' });
  await expect(
    page.getByRole('heading', { level: 1, name: 'Tra cứu đối khớp vận đơn' })
  ).toHaveCount(1);
  await expect(result.getByText('Quy tắc phụ: mã đơn hàng nguồn', { exact: true })).toBeVisible();
  await expect(result.getByText(/Đã khớp duy nhất vận đơn GHNORIG001/)).toBeVisible();
  await expect(result.getByText('Đã giao', { exact: true })).toBeVisible();
  await expect(result).not.toContainText(/SECONDARY_EXACT|\bMATCHED\b|DELIVERED/);
  await expect(result.getByRole('link', { name: 'Xem cước dự kiến vận đơn' })).toHaveAttribute(
    'href',
    `/shipments/${SHIPMENT_ID}/expected-fee`
  );
  await expect(result.getByRole('link', { name: 'Xem chênh lệch phí' })).toHaveAttribute(
    'href',
    `/shipments/${SHIPMENT_ID}/fee-discrepancies`
  );
  expect(Object.fromEntries(seen[0].searchParams)).toEqual({
    carrier_account_id: ACCOUNT_ID,
    waybill: 'GHNREISSUE1',
    source_order_id: 'DH-2026-001',
  });

  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  for (const reference of [ACCOUNT_ID, CID]) {
    await expect(result.getByText(reference, { exact: true })).toBeHidden();
  }
  const technicalDetails = result.getByText('Chi tiết kỹ thuật', { exact: true });
  await technicalDetails.focus();
  await page.keyboard.press('Enter');
  for (const reference of [ACCOUNT_ID, CID]) {
    await expect(result.getByText(reference, { exact: true })).toBeVisible();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const mobileAxe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(mobileAxe.violations).toEqual([]);

  await page.getByLabel('Mã đơn hàng nguồn (tùy chọn)', { exact: true }).fill('DH-RESHIP-2');
  await page.getByRole('button', { name: 'Kiểm tra đối khớp' }).click();
  await expect(result.getByText(/Có từ 2 vận đơn trở lên cùng khớp/)).toBeVisible();
  await expect(result).not.toContainText(/AMBIGUOUS_CANDIDATES|\bAMBIGUOUS\b/);
  await expect(result.getByRole('link', { name: 'Xem cước dự kiến vận đơn' })).toHaveCount(0);
  await expect(result.getByText(ACCOUNT_ID, { exact: true })).toBeHidden();

  await page.getByLabel('Mã đơn hàng nguồn (tùy chọn)', { exact: true }).fill('');
  await page.getByRole('button', { name: 'Kiểm tra đối khớp' }).click();
  await expect(result.getByText('Quy tắc chính: mã vận đơn', { exact: true })).toBeVisible();
  await expect(result.getByText(/Nhập mã đơn hàng nguồn để thử quy tắc phụ/)).toBeVisible();
  await expect(result).not.toContainText(/NO_SOURCE_ORDER_ID|NO_MATCH|PRIMARY_EXACT/);
  expect(Object.fromEntries(seen[2].searchParams)).toEqual({
    carrier_account_id: ACCOUNT_ID,
    waybill: 'GHNREISSUE1',
  });
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await page.getByLabel('Tài khoản hãng vận chuyển', { exact: true }).selectOption(ACCOUNT_ID);
  await page.getByLabel('Mã vận đơn', { exact: true }).fill('GHN999');
  await page.getByRole('button', { name: 'Kiểm tra đối khớp' }).click();

  const denial = page.getByTestId('state-forbidden');
  await expect(denial).toContainText(
    'Tài khoản chưa được cấp quyền chạy hoặc xem kiểm toán đối soát.'
  );
  await expect(denial).not.toContainText('reconciliation:run_review_audit');
  await expect(denial.getByText('corr-403', { exact: true })).toBeHidden();
  await denial.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(denial.getByText('corr-403', { exact: true })).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await page.getByLabel('Tài khoản hãng vận chuyển', { exact: true }).selectOption(ACCOUNT_ID);
  await page.getByLabel('Mã vận đơn', { exact: true }).fill('GHN999');
  await page.getByRole('button', { name: 'Kiểm tra đối khớp' }).click();

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('rejected submit marks and focuses the first invalid field without calling the API', async ({
  page,
}) => {
  let calls = 0;
  await serve(
    page,
    () => {
      calls += 1;
      return { status: 500, json: {} };
    },
    { match: API_MATCH }
  );

  const account = page.getByLabel('Tài khoản hãng vận chuyển', { exact: true });
  const waybill = page.getByLabel('Mã vận đơn', { exact: true });
  const submit = page.getByRole('button', { name: 'Kiểm tra đối khớp' });

  await submit.click();
  await expect(page.locator('#waybill-match-form-error')).toHaveText(
    'Vui lòng nhập đúng mã tài khoản hãng vận chuyển.'
  );
  await expect(account).toHaveAttribute('aria-invalid', 'true');
  await expect(account).toHaveAttribute('aria-describedby', 'waybill-match-form-error');
  await expect(account).toBeFocused();

  await account.selectOption(ACCOUNT_ID);
  await expect(account).not.toHaveAttribute('aria-invalid', 'true');
  await submit.click();
  await expect(waybill).toHaveAttribute('aria-invalid', 'true');
  await expect(waybill).toBeFocused();
  await expect(account).not.toHaveAttribute('aria-invalid', 'true');
  await waybill.fill('GHN999');
  const sourceOrder = page.getByLabel('Mã đơn hàng nguồn (tùy chọn)', { exact: true });
  await sourceOrder.fill('A'.repeat(129));
  await sourceOrder.press('Enter');
  await expect(sourceOrder).toHaveAttribute('aria-invalid', 'true');
  await expect(sourceOrder).toHaveAttribute('aria-describedby', 'waybill-match-form-error');
  await expect(sourceOrder).toBeFocused();
  await expect(page.locator('#waybill-match-form-error')).not.toContainText('source_order_id');
  expect(calls).toBe(0);
});

test('an options denial keeps manual account entry and the scoped lookup', async ({ page }) => {
  allow(page, 403, 404);
  await serveAccountOptions(page, [], failure(403, 'FORBIDDEN'));
  const seen = await serve(page, () => failure(404, 'RESOURCE_NOT_FOUND'), { match: API_MATCH });

  const note = page.getByTestId('account-picker-forbidden');
  await expect(note).toContainText('Bạn có thể nhập mã tài khoản hãng để tra cứu.');
  await expect(note).not.toContainText(/UUID|corr-403/);
  const account = page.getByRole('textbox', { name: 'Tài khoản hãng vận chuyển' });
  await account.fill(ACCOUNT_ID);
  await page.getByLabel('Mã vận đơn', { exact: true }).fill('GHN999');
  await page.getByRole('button', { name: 'Kiểm tra đối khớp' }).click();
  const missing = page.getByRole('alert').filter({
    has: page.getByRole('heading', { name: 'Không tìm thấy tài khoản hoặc vận đơn' }),
  });
  await expect(missing).toBeVisible();
  await expect(missing.getByText('corr-404', { exact: true })).toBeHidden();
  await missing.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(missing.getByText('corr-404', { exact: true })).toBeVisible();
  expect(seen.map((url) => Object.fromEntries(url.searchParams))).toEqual([
    { carrier_account_id: ACCOUNT_ID, waybill: 'GHN999' },
  ]);
});

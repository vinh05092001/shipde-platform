import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import {
  allow,
  failure,
  registerLedgerHarness,
  SECRET,
  serve,
  serveAccountOptions,
} from './cod-ledger-harness';

import {
  ACCOUNT_ID,
  ALT_BATCH,
  BATCH,
  byBatch,
  byLine,
  created,
  FULL_ID,
  IMPORT_ID,
  LINE_ID,
  LINK_ID,
  PERIOD_ID,
  pickerReply,
  reversed,
} from '../src/features/bank-allocations/picker-test-fixtures';

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import Page from './src/app/reconciliation/bank-allocations/page';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/bank-allocations');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(AppShell, { defaultOpen: true }, React.createElement(Page))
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
test.beforeEach(async ({ page }) => {
  await page.addStyleTag({ content: styles });
  await serveAccountOptions(page, [ACCOUNT_ID]);
  await page.route(
    /\/api\/v1\/(bank-statements\/imports|bank-reference-matches|audit-periods)(?:[/?]|$)/,
    (route) => route.fulfill(pickerReply(new URL(route.request().url()).pathname))
  );
});

const api = { match: /\/api\/v1\/bank-allocations/ };
const section = (page: Page, title: string) => page.getByRole('region', { name: title });
const editor = (page: Page) => section(page, 'Lập phân bổ');
const lookup = (page: Page) => section(page, 'Tra cứu phân bổ');
const confirm = (page: Page) => page.getByRole('button', { name: 'Xác nhận phân bổ' });
const query = (page: Page) => page.getByRole('button', { name: 'Xem phân bổ' });
const amount = (page: Page) => page.getByLabel('Số tiền phân bổ (đồng)');
const lineField = (page: Page) => editor(page).getByLabel('Giao dịch nhận tiền', { exact: true });
const batchField = (page: Page) => editor(page).getByLabel('Đợt đối soát', { exact: true });

async function selectLine(page: Page, target: 'create' | 'lookup') {
  const scope = target === 'create' ? editor(page) : lookup(page);
  await scope.getByLabel('Tệp sao kê ngân hàng').selectOption(IMPORT_ID);
  const field = scope.getByLabel(
    target === 'create' ? 'Giao dịch nhận tiền' : 'Giao dịch cần xem',
    { exact: true }
  );
  await field.selectOption(LINE_ID);
  return field;
}

test('exact reference preselects the batch, caps the amount, and keeps lookup and reversal', async ({
  page,
}) => {
  let allocated = 400000;
  await serve(
    page,
    (url, route) => {
      const id = url.searchParams.get('bank_line_id');
      if (id) return id === FULL_ID ? byLine(1000000, FULL_ID) : byLine(allocated);
      if (url.searchParams.has('batch_ref')) return byBatch(750000);
      if (url.pathname.endsWith('/reverse')) {
        expect(route.request().postDataJSON()).toEqual({
          reason_code: 'WRONG_AMOUNT',
          note: 'Điều chỉnh số tiền',
        });
        allocated = 0;
        return reversed;
      }
      expect(route.request().headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
      expect(route.request().postDataJSON()).toEqual({
        bank_line_id: LINE_ID,
        carrier_account_id: ACCOUNT_ID,
        batch_ref: BATCH,
        amount_vnd: 600000,
      });
      allocated = 600000;
      return created;
    },
    api
  );
  const field = await selectLine(page, 'create');
  await expect(
    field.getByRole('option', { name: /TX-001.*17:00 05\/12\/2026.*Còn 600.000/ })
  ).toHaveCount(1);
  await expect(field.getByRole('option', { name: /TX-00[234]/ })).toHaveCount(0);
  await expect(batchField(page)).toHaveValue(BATCH);
  await expect(amount(page)).toHaveValue('600000');
  await confirm(page).click();
  await expect(page.getByText(/Đã xác nhận phân bổ/)).toBeVisible();

  const find = await selectLine(page, 'lookup');
  await expect(find.getByRole('option', { name: /TX-002.*Còn 0/ })).toHaveCount(1);
  await query(page).click();
  const results = page.getByRole('table', { name: 'Các khoản phân bổ đã xác nhận' });
  await expect(results.getByText(BATCH)).toBeVisible();
  await expect(results.getByText('17:00 05/12/2026')).toBeVisible();
  await expect(results.getByText(LINE_ID, { exact: false })).toBeHidden();
  await expect(lookup(page).getByText('corr-list-1', { exact: true })).toBeHidden();
  await page.getByRole('button', { name: 'Hoàn tác phân bổ' }).click();
  await page.getByLabel('Ghi chú hoàn tác (bắt buộc)').fill('Điều chỉnh số tiền');
  await page.getByRole('button', { name: 'Xác nhận hoàn tác' }).click();
  await expect(page.getByRole('heading', { name: 'Chưa có khoản phân bổ' })).toBeVisible();
  await expect(page.locator('main')).not.toContainText('WRONG_AMOUNT');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('switches the exact batch to a period batch and keeps the draft and key on failed saves', async ({
  page,
}) => {
  allow(page, 503);
  const keys: string[] = [];
  await serve(
    page,
    (url, route) => {
      if (route.request().method() === 'GET') {
        const id = url.searchParams.get('bank_line_id');
        return id
          ? id === FULL_ID
            ? byLine(1000000, FULL_ID)
            : byLine(300000)
          : byBatch(400000, url.searchParams.get('batch_ref') ?? BATCH);
      }
      keys.push(route.request().headers()['idempotency-key']);
      expect(route.request().postDataJSON().batch_ref).toBe(ALT_BATCH);
      return failure(503, 'UNAVAILABLE');
    },
    api
  );
  await selectLine(page, 'create');
  await editor(page).getByLabel('Kỳ đối soát').selectOption(PERIOD_ID);
  await expect(batchField(page).getByRole('option', { name: /DOT-12.*900.000/ })).toHaveCount(1);
  await batchField(page).selectOption(ALT_BATCH);
  await expect(amount(page)).toHaveValue('400000');
  for (const [index, value] of ['300000', '300000', '350000'].entries()) {
    await amount(page).fill(value);
    await confirm(page).click();
    await expect.poll(() => keys.length).toBe(index + 1);
    await expect(page.getByText(/tạm thời không phản hồi/)).toBeVisible();
    await expect(amount(page)).toHaveValue(value);
  }
  expect(keys[1]).toBe(keys[0]);
  expect(keys[2]).not.toBe(keys[0]);
});

test('focuses missing fields, permits a technical line entry, and does not leak API errors', async ({
  page,
}) => {
  allow(page, 409);
  let posts = 0;
  await serve(
    page,
    () => {
      posts++;
      return failure(409, 'LINE_OVER_ALLOCATED');
    },
    api
  );
  await confirm(page).click();
  await expect(lineField(page)).toBeFocused();
  await expect(lineField(page)).toHaveAttribute('aria-describedby', 'bank-alloc-form-error');
  await editor(page).getByText('Chi tiết kỹ thuật', { exact: true }).first().click();
  await editor(page).getByLabel('Mã dòng sao kê', { exact: true }).fill(LINE_ID);
  await expect(lineField(page)).not.toHaveAttribute('aria-invalid', 'true');
  await confirm(page).click();
  const account = editor(page).getByLabel('Tài khoản hãng vận chuyển', { exact: true });
  await expect(account).toBeFocused();
  await query(page).click();
  await expect(lookup(page).getByLabel('Giao dịch cần xem')).toBeFocused();
  expect(posts).toBe(0);
  await account.selectOption(ACCOUNT_ID);
  await editor(page).getByLabel('Kỳ đối soát').selectOption(PERIOD_ID);
  await batchField(page).selectOption(ALT_BATCH);
  await amount(page).fill('900000');
  await confirm(page).click();
  await expect(page.getByText(/vượt quá số dư còn lại của giao dịch ngân hàng/)).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('batch lookup is usable at 390px and clears the applied filter', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const seen = await serve(page, () => byBatch(-10000, ALT_BATCH), api);
  await page.getByLabel('Tra cứu theo').selectOption('batch');
  const area = lookup(page);
  await area.getByLabel('Tài khoản hãng cần xem', { exact: true }).selectOption(ACCOUNT_ID);
  await area.getByLabel('Kỳ đối soát').selectOption(PERIOD_ID);
  const field = area.getByLabel('Đợt đối soát cần xem', { exact: true });
  await field.selectOption(ALT_BATCH);
  await query(page).click();
  await expect(page.getByText('Đã phân bổ vượt giá trị ròng', { exact: false })).toBeVisible();
  await expect(page.getByText('-10.000 đ', { exact: true })).toBeVisible();
  expect(Object.fromEntries(seen[0].searchParams)).toEqual({
    carrier_account_id: ACCOUNT_ID,
    batch_ref: ALT_BATCH,
  });
  await expect(page.locator('main table tbody tr')).toHaveCSS('display', 'grid');
  expect(
    await page.locator('main.console-page').evaluate((el) => el.scrollWidth <= el.clientWidth)
  ).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.getByRole('button', { name: 'Xóa lọc' }).click();
  await expect(field).toHaveValue('');
  await expect(page.getByRole('table')).toHaveCount(0);
});

test('lookup retries without leaking server details, and a subsequent 401 signs out', async ({
  page,
}) => {
  allow(page, 503, 403, 401);
  let attempts = 0;
  await serve(
    page,
    () => {
      attempts++;
      if (attempts === 1) return failure(503, 'UNAVAILABLE');
      if (attempts === 2) return failure(403, 'FORBIDDEN');
      return failure(401, 'SESSION_INVALID');
    },
    api
  );
  const area = lookup(page);
  await area.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await area.getByLabel('Mã dòng sao kê', { exact: true }).fill(LINE_ID);
  await query(page).click();
  const error = page.getByTestId('state-error');
  await expect(error.getByText('corr-503')).toBeHidden();
  await error.getByText('Chi tiết kỹ thuật').click();
  await expect(error.getByText('corr-503')).toBeVisible();
  await error.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('state-forbidden').getByText('corr-403')).toBeHidden();
  await expect(page.getByTestId('state-forbidden').getByRole('heading')).toContainText(
    'Bạn chưa có quyền xem phân bổ'
  );
  await query(page).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';
import {
  STATEMENT_A,
  STATEMENT_B,
  awaiting,
  entry,
  list,
  multiple,
  registerLedgerHarness,
  serve,
  short,
} from './cod-ledger-harness';

registerLedgerHarness();

test('lists expected against carrier-reported COD per line with state and drill-down', async ({
  page,
}) => {
  const seen = await serve(page, () => list([entry(1), short(2), awaiting(3), multiple(4)]));
  await expect(page.getByRole('region', { name: 'Bảng sổ COD theo vận đơn' })).toHaveAttribute(
    'tabindex',
    '0'
  );
  const matched = page.getByTestId(`ledger-row-${entry(1).shipment_id}`);
  await expect(matched).toContainText('GHN000001');
  await expect(matched).toContainText('DH-1');
  await expect(matched).toContainText('250.000 đ');
  await expect(matched).toContainText('Khớp báo cáo hãng');
  const shortRow = page.getByTestId(`ledger-row-${short(2).shipment_id}`);
  await expect(shortRow).toContainText('200.000 đ');
  await expect(shortRow).toContainText('- 50.000 đ');
  await expect(shortRow).toContainText('Hãng báo thiếu');
  const waiting = page.getByTestId(`ledger-row-${awaiting(3).shipment_id}`);
  await expect(waiting).toContainText('J&T Express');
  await expect(waiting).toContainText('Chưa ghi nhận');
  await expect(waiting).toContainText('Hãng chưa báo');
  await expect(waiting).toContainText('Chờ hãng báo');
  expect(seen[0].searchParams.get('page')).toBe('1');
  expect(seen[0].searchParams.get('page_size')).toBe('50');
  expect(seen[0].searchParams.has('carrier_code')).toBe(false);

  // Two statements: the line never sums them; each statement keeps its own amount.
  const multi = page.getByTestId(`ledger-row-${multiple(4).shipment_id}`);
  await expect(multi).toContainText('Nhiều bảng kê');
  await expect(multi).not.toContainText('370.000 đ');
  const detail = page.getByTestId(`ledger-detail-${multiple(4).shipment_id}`);
  await expect(detail).toBeHidden();
  const toggle = multi.getByRole('button', { name: /chi tiết/ });
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(detail).toContainText('Bảng kê của hãng (2)');
  await expect(detail.getByText(STATEMENT_A, { exact: true })).toBeHidden();
  await expect(detail.getByText(STATEMENT_B, { exact: true })).toBeHidden();
  await expect(detail.getByRole('listitem').filter({ hasText: 'Bảng kê 1' })).toContainText(
    '250.000 đ'
  );
  await expect(detail.getByRole('listitem').filter({ hasText: 'Bảng kê 2' })).toContainText(
    '120.000 đ'
  );
  await detail.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(detail.getByText(STATEMENT_A, { exact: true })).toBeVisible();
  await expect(detail.getByText(STATEMENT_B, { exact: true })).toBeVisible();
  await expect(detail).toContainText('không cộng dồn');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await multi.getByRole('button', { name: /Ẩn chi tiết/ }).click();
  await expect(detail).toBeHidden();

  await waiting.getByRole('button', { name: /Xem chi tiết/ }).click();
  await expect(page.getByTestId(`ledger-detail-${awaiting(3).shipment_id}`)).toContainText(
    'Chưa có bảng kê nào báo vận đơn này.'
  );
});

test('state chips narrow the loaded page and show their counts', async ({ page }) => {
  const seen = await serve(page, () => list([entry(1), short(2), short(5), awaiting(3)]));
  const chips = page.getByRole('group', { name: 'Trạng thái trên trang 1' });
  await expect(chips.getByRole('button', { name: 'Tất cả (4)' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await chips.getByRole('button', { name: 'Hãng báo thiếu (2)' }).click();
  await expect(page.getByTestId(`ledger-row-${short(2).shipment_id}`)).toBeVisible();
  await expect(page.getByTestId(`ledger-row-${short(5).shipment_id}`)).toBeVisible();
  await expect(page.getByTestId(`ledger-row-${entry(1).shipment_id}`)).toHaveCount(0);

  await chips.getByRole('button', { name: 'Nhiều bảng kê (0)' }).click();
  await expect(page.getByTestId('state-filter-empty')).toContainText(
    'Không có dòng nào ở trạng thái này'
  );
  await page.getByRole('button', { name: 'Hiện tất cả' }).click();
  await expect(page.getByTestId(`ledger-row-${entry(1).shipment_id}`)).toBeVisible();
  await chips.getByRole('button', { name: 'Chờ hãng báo (1)' }).click();
  await expect(page.getByTestId(`ledger-row-${awaiting(3).shipment_id}`)).toBeVisible();
  await chips.getByRole('button', { name: 'Tất cả (4)' }).click();
  await expect(page.locator('[data-testid^="ledger-row-"]')).toHaveCount(4);
  // Page-local filter: no request is sent for a state change.
  expect(seen).toHaveLength(1);
});

test('carrier filter queries the API from page 1; paging moves through full pages', async ({
  page,
}) => {
  const full = Array.from({ length: 50 }, (_, i) => entry(i + 1));
  const seen = await serve(page, (url) => {
    const n = Number(url.searchParams.get('page'));
    return n === 1 ? list(full) : list([short(100)], n);
  });
  const next = page.getByRole('button', { name: 'Trang sau' });
  const previous = page.getByRole('button', { name: 'Trang trước' });
  await expect(page.getByTestId(`ledger-row-${entry(50).shipment_id}`)).toBeVisible();
  await expect(previous).toBeDisabled();
  await next.click();
  await expect(page.getByTestId(`ledger-row-${short(100).shipment_id}`)).toBeVisible();
  expect(seen.at(-1)!.searchParams.get('page')).toBe('2');
  await expect(next).toBeDisabled();
  await previous.click();
  await expect(page.getByTestId(`ledger-row-${entry(1).shipment_id}`)).toBeVisible();

  await next.click();
  await expect(page.getByText('Trang 2', { exact: true })).toBeVisible();
  // "Trang 2" shows while page 2 still loads; the carrier change would abort that request.
  await expect(page.getByTestId(`ledger-row-${short(100).shipment_id}`)).toBeVisible();
  await page.getByLabel('Hãng vận chuyển').selectOption('VIETTEL_POST');
  await expect(page.getByTestId(`ledger-row-${entry(1).shipment_id}`)).toBeVisible();
  const last = seen.at(-1)!;
  expect(last.searchParams.get('carrier_code')).toBe('VIETTEL_POST');
  expect(last.searchParams.get('page')).toBe('1');
});

test('empty ledger, empty carrier and empty later page each offer the next step', async ({
  page,
}) => {
  const seen = await serve(page, (url) => {
    const n = Number(url.searchParams.get('page'));
    if (url.searchParams.has('carrier_code')) return list([]);
    return n === 1 ? list(Array.from({ length: 50 }, (_, i) => entry(i + 1))) : list([], n);
  });
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.getByTestId('state-empty')).toContainText('Trang này không còn dòng nào');
  await page.getByRole('button', { name: 'Về trang trước' }).click();
  await expect(page.getByTestId(`ledger-row-${entry(1).shipment_id}`)).toBeVisible();
  await page.getByLabel('Hãng vận chuyển').selectOption('GHTK');
  await expect(page.getByTestId('state-empty')).toContainText(
    'Không có vận đơn COD nào của hãng này'
  );
  await page.getByTestId('state-empty').getByRole('button', { name: 'Xoá bộ lọc' }).click();
  await expect(page.getByTestId(`ledger-row-${entry(1).shipment_id}`)).toBeVisible();
  expect(seen.at(-1)!.searchParams.has('carrier_code')).toBe(false);
});

test('shows a single heading, a desktop table and stacked ledger rows at 390px', async ({
  page,
}) => {
  // Compile the application styles rather than checking unstyled DOM structure.
  const require = createRequire(resolve('package.json'));
  const tailwind = require('@tailwindcss/postcss');
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  const from = resolve('src/app/globals.css');
  const source = readFileSync(from, 'utf8').replace(/^@import url\([^)]*\);/m, '');
  const { css } = await postcss([tailwind({ base: process.cwd() })]).process(source, { from });
  await page.setViewportSize({ width: 1440, height: 900 });
  await serve(page, () => list([entry(1), short(2)]));
  await page.addStyleTag({ content: css });
  const table = page.getByTestId('ledger-table');
  const row = page.getByTestId(`ledger-row-${entry(1).shipment_id}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Sổ COD', exact: true })).toHaveCount(1);
  await expect(table.getByRole('columnheader', { name: 'COD dự kiến' })).toBeVisible();
  await expect(row).toHaveCSS('display', 'table-row');

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(row).toHaveCSS('display', 'grid');
  await expect(table.getByRole('columnheader', { name: 'COD dự kiến' })).toHaveCount(1);
  await expect(row.getByText('COD dự kiến', { exact: true })).toBeVisible();
  await expect(row.getByText('250.000 đ', { exact: true }).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const toggle = row.getByRole('button', { name: 'Xem chi tiết vận đơn GHN000001' });
  await toggle.focus();
  await page.keyboard.press('Enter');
  const detail = page.getByTestId(`ledger-detail-${entry(1).shipment_id}`);
  await expect(detail).toBeVisible();
  await detail.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(detail.getByText(STATEMENT_A, { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect((await new AxeBuilder({ page }).include('main').analyze()).violations).toEqual([]);
});

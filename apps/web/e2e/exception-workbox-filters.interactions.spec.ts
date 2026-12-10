import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';
import { ME_BODY } from '../src/tests/exception-access-fixtures';
import { item, list, registerWorkboxHarness, serve } from './exception-workbox-fixtures';

// FEAT-EXC-02 Slice B2 (D16-D19), redesigned in B4: every filter applies on its own (selects at
// once, typed values on Enter or leaving the field, only when valid), with chips and "Xóa lọc"
// on the shared FilterBar.
registerWorkboxHarness();

const SELF = ME_BODY.data.id;
const box = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });
const more = (page: Page) => page.getByRole('button', { name: /^Thêm bộ lọc/ });
const chipList = (page: Page) => page.getByRole('list', { name: 'Bộ lọc đang áp dụng' });
const search = (page: Page) => page.getByRole('textbox', { name: 'Tìm mã vận đơn' });

test('clearing the empty result with Enter restores defaults and focuses the search box', async ({
  page,
}) => {
  const seen = await serve(page, {
    list: (url) => list(url.searchParams.has('carrier_code') ? [] : [item(1)]),
  });
  await expect(page.getByTestId('exception-table')).toBeVisible();
  await page.getByLabel('Hãng vận chuyển', { exact: true }).selectOption('JT');
  const empty = page.getByTestId('state-empty');
  await expect(empty).toContainText('Không có ngoại lệ nào khớp bộ lọc');
  await expect(page.getByRole('navigation', { name: 'Phân trang' })).toHaveCount(0);
  const clear = empty.getByRole('button', { name: 'Xóa lọc' });
  await clear.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('exception-table')).toBeVisible();
  await expect(search(page)).toBeFocused();
  expect(seen.at(-1)?.search).toBe('?page=1&page_size=50');
});

test('invalid COD is marked, takes focus on Enter and keeps the applied list', async ({ page }) => {
  const seen = await serve(page, { list: () => list([item(1)]) });
  const row = page.getByTestId(`exception-row-${item(1).id}`);
  await expect(row).toBeVisible();
  const sent = seen.length;
  await more(page).click();
  const cod = box(page, 'COD từ (₫)');
  await cod.fill('-1');
  await cod.press('Enter');
  await expect(cod).toHaveAttribute('aria-invalid', 'true');
  await expect(cod).toBeFocused();
  await expect(row).toBeVisible();
  await page.waitForTimeout(600);
  expect(seen).toHaveLength(sent);
});

test('a typed bound applies on Enter, returns to page one and lives in history', async ({
  page,
}) => {
  const rows = Array.from({ length: 50 }, (_, index) => item(index + 1));
  const seen = await serve(page, {
    list: (url) => list(rows, Number(url.searchParams.get('page'))),
  });
  await expect(page.getByTestId('exception-table')).toBeVisible();
  await page.getByLabel('Hãng vận chuyển', { exact: true }).selectOption('GHN');
  await expect.poll(() => seen.at(-1)?.search).toBe('?page=1&page_size=50&carrier_code=GHN');
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.getByRole('caption')).toContainText('trang 2');
  await more(page).click();
  await box(page, 'COD từ (₫)').fill('0123');
  await box(page, 'COD từ (₫)').press('Enter');
  await expect
    .poll(() => seen.at(-1)?.search)
    .toBe('?page=1&page_size=50&carrier_code=GHN&cod_min=123');
  await expect(page.getByRole('caption')).toContainText('trang 1');
  await expect(page).toHaveURL(/\/exceptions\?carrier_code=GHN&cod_min=123$/);
  await expect(page.getByTestId('exception-filter-chip-cod_min')).toHaveText('COD từ (₫): 123');
  await page.goBack();
  await expect(page.getByRole('caption')).toContainText('trang 2');
  await more(page).click();
  await expect(box(page, 'COD từ (₫)')).toHaveValue('');
  await page.goForward();
  await expect(page.getByRole('caption')).toContainText('trang 1');
  await expect(box(page, 'COD từ (₫)')).toHaveValue('123');
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.getByRole('caption')).toContainText('trang 2');
  await page.getByRole('button', { name: 'Xóa lọc', exact: true }).press('Enter');
  await expect.poll(() => seen.at(-1)?.search).toBe('?page=1&page_size=50');
  await expect(search(page)).toBeFocused();
});

test('carrier, due card, owner and ranges are sent as D12 filters; chips remove them', async ({
  page,
}) => {
  const summaries: URL[] = [];
  const seen = await serve(page, {
    summarySeen: summaries,
    list: (url) =>
      list([item(1, { assigned_to: url.searchParams.get('assigned_to') === SELF ? SELF : null })]),
  });
  const row = page.getByTestId(`exception-row-${item(1).id}`);
  await expect(row).toBeVisible();
  const last = () => seen.at(-1)?.searchParams.toString();

  await page.getByLabel('Hãng vận chuyển', { exact: true }).selectOption('GHN');
  await expect.poll(last).toBe('page=1&page_size=50&carrier_code=GHN');
  await page.getByTestId('summary-card-overdue').click();
  await expect.poll(last).toBe('page=1&page_size=50&carrier_code=GHN&due_state=OVERDUE');
  await page.getByLabel('Người xử lý', { exact: true }).selectOption({ label: 'Tôi phụ trách' });
  await expect
    .poll(last)
    .toBe(`page=1&page_size=50&carrier_code=GHN&assigned_to=${SELF}&due_state=OVERDUE`);
  await expect(row).toContainText('Tôi');
  await expect(row).not.toContainText(SELF);

  await more(page).focus();
  await page.keyboard.press('Enter');
  for (const [name, value] of [
    ['COD từ (₫)', '0500000'],
    ['COD đến (₫)', '2000000'],
    ['Tuổi ngoại lệ đến (giờ)', '72'],
  ]) {
    await box(page, name).fill(value);
    await box(page, name).press('Enter');
  }
  await expect
    .poll(last)
    .toBe(
      `page=1&page_size=50&carrier_code=GHN&assigned_to=${SELF}&due_state=OVERDUE` +
        '&max_age_hours=72&cod_min=500000&cod_max=2000000'
    );
  // The counts follow the same filters (D22), without paging.
  await expect
    .poll(() => summaries.at(-1)?.searchParams.toString())
    .toBe(
      `carrier_code=GHN&assigned_to=${SELF}&due_state=OVERDUE&max_age_hours=72` +
        '&cod_min=500000&cod_max=2000000'
    );
  await expect(chipList(page).getByRole('listitem')).toHaveText([
    'Hãng vận chuyển: GHN',
    'Người xử lý: Tôi phụ trách',
    'Mức gấp: Quá hạn',
    'COD từ (₫): 500.000',
    'COD đến (₫): 2.000.000',
    'Tuổi ngoại lệ đến (giờ): 72',
  ]);
  await expect(row).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByRole('button', { name: 'Bỏ lọc COD từ (₫): 500.000' }).click();
  await expect.poll(last).not.toContain('cod_min');
  expect(last()).toContain('cod_max=2000000');
  await expect(box(page, 'COD từ (₫)')).toHaveValue('');
  await expect(box(page, 'Tuổi ngoại lệ đến (giờ)')).toHaveValue('72');
  await page
    .getByLabel('Người xử lý', { exact: true })
    .selectOption({ label: 'Chưa có người xử lý' });
  await expect.poll(last).toContain('assigned_to=UNASSIGNED');
  await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click();
  await expect.poll(last).toBe('page=1&page_size=50');
  // The inputs restart from the cleared filters, folded away.
  await expect(more(page)).toHaveAttribute('aria-expanded', 'false');
  await more(page).click();
  await expect(box(page, 'Tuổi ngoại lệ đến (giờ)')).toHaveValue('');
  await expect(page.getByLabel('Hãng vận chuyển', { exact: true })).toHaveValue('');
  await expect(page.getByTestId('summary-card-overdue')).toHaveAttribute('aria-pressed', 'false');
});

test('an invalid range is marked and sends nothing; a row outside the filters is an error', async ({
  page,
}) => {
  // item(1) has 0 failed attempts, so it lies outside any min_attempts above 0.
  const seen = await serve(page, { list: () => list([item(1)]) });
  await expect(page.getByTestId(`exception-row-${item(1).id}`)).toBeVisible();

  await more(page).click();
  const [low, high, cod] = [
    box(page, 'Số lần giao thất bại từ (lần)'),
    box(page, 'Số lần giao thất bại đến (lần)'),
    box(page, 'COD từ (₫)'),
  ];
  // A max of 1 still holds item(1); a min of 3 above it is then refused on the max field.
  await high.fill('1');
  await high.press('Enter');
  await expect.poll(() => seen.at(-1)?.searchParams.get('max_attempts')).toBe('1');
  const sent = seen.length;
  await low.fill('3');
  await low.press('Enter');
  await cod.fill('-5');
  await cod.press('Enter');
  await expect(high).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Phải lớn hơn hoặc bằng giá trị "Từ".')).toBeVisible();
  await expect(cod).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText(/Nhập số nguyên từ 0 đến 9\.007\.199\.254\.740\.991/)).toBeVisible();
  await page.waitForTimeout(600);
  expect(seen.length).toBe(sent);

  // Clearing the COD fixes that field; the pair is still refused, so nothing is sent.
  await cod.fill('');
  await cod.press('Enter');
  await expect(cod).not.toHaveAttribute('aria-invalid', 'true');
  await expect(high).toHaveAttribute('aria-invalid', 'true');
  expect(seen).toHaveLength(sent);
  // The answer holds a row the filter excludes: never shown, an error with the lookup code.
  await high.fill('');
  await high.press('Enter');
  await expect.poll(() => seen.at(-1)?.searchParams.get('min_attempts')).toBe('3');
  const panel = page.getByTestId('state-error');
  await expect(panel).toContainText('Chưa tải được hộp việc ngoại lệ');
  await expect(panel).toContainText('corr-list');
  await expect(page.getByTestId('exception-table')).toHaveCount(0);
});

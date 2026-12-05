import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';
import { ME_BODY } from '../src/tests/exception-access-fixtures';
import { item, list, registerWorkboxHarness, serve } from './exception-workbox-fixtures';

// FEAT-EXC-02 Slice B2 (D16-D19): the D12 filter controls on /exceptions over stubbed answers.
registerWorkboxHarness();

const SELF = ME_BODY.data.id;
const box = (page: Page, name: string) => page.getByRole('textbox', { name, exact: true });

test('carrier, due state, owner and ranges are sent as D12 filters; clearing sends none', async ({
  page,
}) => {
  const seen = await serve(page, {
    list: (url) =>
      list([item(1, { assigned_to: url.searchParams.get('assigned_to') === SELF ? SELF : null })]),
  });
  const row = page.getByTestId(`exception-row-${item(1).id}`);
  await expect(row).toBeVisible();
  const last = () => seen.at(-1)?.searchParams.toString();

  await page.getByLabel('Hãng vận chuyển').selectOption('GHN');
  await expect.poll(last).toBe('page=1&page_size=50&carrier_code=GHN');
  await page.getByLabel('Mức gấp').selectOption('OVERDUE');
  await expect.poll(last).toBe('page=1&page_size=50&carrier_code=GHN&due_state=OVERDUE');
  await page.getByLabel('Người xử lý').selectOption({ label: 'Tôi phụ trách' });
  await expect
    .poll(last)
    .toBe(`page=1&page_size=50&carrier_code=GHN&assigned_to=${SELF}&due_state=OVERDUE`);
  await expect(row).toContainText(SELF);

  await box(page, 'COD từ (₫)').fill('0500000');
  await box(page, 'COD đến (₫)').fill('2000000');
  await box(page, 'Tuổi ngoại lệ đến (giờ)').fill('72');
  await page.getByRole('button', { name: 'Áp dụng' }).click();
  await expect
    .poll(last)
    .toBe(
      `page=1&page_size=50&carrier_code=GHN&assigned_to=${SELF}&due_state=OVERDUE` +
        '&max_age_hours=72&cod_min=500000&cod_max=2000000'
    );
  await expect(row).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByLabel('Người xử lý').selectOption({ label: 'Chưa có người xử lý' });
  await expect.poll(last).toContain('assigned_to=UNASSIGNED');
  await page.getByRole('button', { name: 'Xoá bộ lọc' }).first().click();
  await expect.poll(last).toBe('page=1&page_size=50');
  await expect(box(page, 'COD từ (₫)')).toHaveValue('');
  await expect(page.getByLabel('Hãng vận chuyển')).toHaveValue('');
});

test('an invalid range is marked and sends nothing; a row outside the filters is an error', async ({
  page,
}) => {
  // item(1) has 0 failed attempts, so it lies outside any min_attempts above 0.
  const seen = await serve(page, { list: () => list([item(1)]) });
  await expect(page.getByTestId(`exception-row-${item(1).id}`)).toBeVisible();
  const sent = seen.length;

  await box(page, 'Số lần giao thất bại từ (lần)').fill('3');
  await box(page, 'Số lần giao thất bại đến (lần)').fill('1');
  await box(page, 'COD từ (₫)').fill('-5');
  await page.getByRole('button', { name: 'Áp dụng' }).click();
  await expect(box(page, 'Số lần giao thất bại đến (lần)')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Phải lớn hơn hoặc bằng giá trị "Từ".')).toBeVisible();
  await expect(box(page, 'COD từ (₫)')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText(/Nhập số nguyên từ 0 đến 9\.007\.199\.254\.740\.991/)).toBeVisible();
  expect(seen.length).toBe(sent);

  // The answer holds a row the filter excludes: never shown, an error with the lookup code.
  await box(page, 'COD từ (₫)').fill('');
  await box(page, 'Số lần giao thất bại đến (lần)').fill('');
  await page.getByRole('button', { name: 'Áp dụng' }).click();
  await expect.poll(() => seen.at(-1)?.searchParams.get('min_attempts')).toBe('3');
  const panel = page.getByTestId('state-error');
  await expect(panel).toContainText('Chưa tải được hộp việc ngoại lệ');
  await expect(panel).toContainText('corr-list');
  await expect(page.getByTestId('exception-table')).toHaveCount(0);
});

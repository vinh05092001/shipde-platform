import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { COLLEAGUE, item, list, registerWorkboxHarness, serve } from './exception-workbox-fixtures';

// FEAT-EXC-02 Slice B3 (redesigned in B4): warehouse and another operator as filters on /exceptions.
registerWorkboxHarness();

const WH_ID = 'abcdef01-1111-4111-8111-111111111111';
const OTHER_OPERATOR_ID = 'abcdef02-9999-4999-8999-999999999999';

test('without the warehouse list, typed warehouse and owner ids are checked, lowercased and sent', async ({
  page,
}) => {
  const seen = await serve(page, {
    // An off-contract warehouse answer: the screen falls back to typing the warehouse id.
    warehouses: () => ({ json: { data: 'unavailable' } }),
    // Nor can the owner picker be read: a colleague's id is typed instead (D27 fallback).
    assignees: () => ({ json: { data: 'unavailable' } }),
    list: (url) => {
      const assigned = url.searchParams.get('assigned_to');
      return list([
        item(1, {
          warehouse_id: WH_ID,
          assigned_to: assigned === OTHER_OPERATOR_ID ? OTHER_OPERATOR_ID : null,
        }),
      ]);
    },
  });

  await expect(page.getByTestId(`exception-row-${item(1).id}`)).toBeVisible();
  const countBeforeInvalid = seen.length;

  await page.getByRole('button', { name: /^Thêm bộ lọc/ }).click();
  await page.getByLabel('Mã kho').fill('WH-NOT-UUID');
  await page.getByLabel('Mã kho').press('Enter');
  await page.getByLabel('Người xử lý', { exact: true }).selectOption('OTHER');
  await page.getByLabel('Mã người xử lý').fill('not-a-user');
  await page.getByLabel('Mã người xử lý').press('Enter');
  await expect(page.getByLabel('Mã người xử lý')).toHaveAccessibleDescription(
    'Nhập đúng mã định danh người xử lý.'
  );
  await expect(page.getByLabel('Mã kho')).toHaveAttribute('aria-invalid', 'true');
  await page.getByLabel('Mã kho').press('Enter');
  await expect(page.getByLabel('Mã kho')).toBeFocused();
  expect(seen.length).toBe(countBeforeInvalid);

  await page.getByLabel('Mã người xử lý').fill(OTHER_OPERATOR_ID.toUpperCase());
  await page.getByLabel('Mã người xử lý').press('Enter');
  await expect
    .poll(() => seen.at(-1)?.searchParams.toString())
    .toBe(`page=1&page_size=50&assigned_to=${OTHER_OPERATOR_ID}`);
  await page.getByLabel('Mã kho').fill(WH_ID.toUpperCase());
  await page.getByLabel('Mã kho').press('Enter');
  await expect
    .poll(() => seen.at(-1)?.searchParams.toString())
    .toBe(`page=1&page_size=50&warehouse_id=${WH_ID}&assigned_to=${OTHER_OPERATOR_ID}`);
  // An owner nobody names shows as "Nhân viên khác"; the id stays in the tooltip only.
  const row = page.getByTestId(`exception-row-${item(1).id}`);
  await expect(row).toContainText('Nhân viên khác');
  await expect(row).not.toContainText(OTHER_OPERATOR_ID);
  await expect(row.getByTitle(`Mã người xử lý: ${OTHER_OPERATOR_ID}`)).toBeVisible();
  const warehouseChip = page.getByTestId('exception-filter-chip-warehouse_id');
  await expect(warehouseChip).toHaveText('Mã kho: Kho đã chọn');
  await expect(warehouseChip).not.toContainText(WH_ID.slice(0, 8));
  await expect(page.getByTestId('exception-filter-chip-owner')).toHaveText(
    'Người xử lý: Nhân viên khác'
  );

  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click();
  await expect.poll(() => seen.at(-1)?.searchParams.toString()).toBe('page=1&page_size=50');
  await page.getByRole('button', { name: /^Thêm bộ lọc/ }).click();
  await expect(page.getByLabel('Mã kho')).toHaveValue('');
});

test('with the warehouse list, the warehouse is picked by name and shown by name', async ({
  page,
}) => {
  const seen = await serve(page, {
    warehouses: () => ({
      json: { data: [{ id: WH_ID.toUpperCase(), name: 'Kho Hà Nội' }] },
    }),
    list: () => list([item(1, { warehouse_id: WH_ID })]),
  });
  await expect(page.getByTestId(`exception-row-${item(1).id}`)).toBeVisible();
  await page.getByRole('button', { name: /^Thêm bộ lọc/ }).click();
  await page.getByLabel('Kho', { exact: true }).selectOption({ label: 'Kho Hà Nội' });
  await expect
    .poll(() => seen.at(-1)?.searchParams.toString())
    .toBe(`page=1&page_size=50&warehouse_id=${WH_ID}`);
  await expect(page.getByTestId('exception-filter-chip-warehouse_id')).toHaveText(
    'Kho: Kho Hà Nội'
  );
  // The count badge says how many filters behind "Thêm bộ lọc" are in force.
  await expect(
    page.getByRole('button', { name: /^Thêm bộ lọc\s*1 bộ lọc đang áp dụng$/ })
  ).toBeVisible();
  await page.getByRole('button', { name: 'Bỏ lọc Kho: Kho Hà Nội' }).click();
  await expect.poll(() => seen.at(-1)?.searchParams.toString()).toBe('page=1&page_size=50');
  await expect(page.getByLabel('Kho', { exact: true })).toHaveValue('');
});

test('with the owner picker, a colleague is picked and shown by name (D27)', async ({ page }) => {
  const seen = await serve(page, {
    list: (url) =>
      list([
        item(1, {
          assigned_to: url.searchParams.get('assigned_to') === COLLEAGUE ? COLLEAGUE : null,
        }),
      ]),
  });
  await expect(page.getByTestId(`exception-row-${item(1).id}`)).toBeVisible();
  const owner = page.getByLabel('Người xử lý', { exact: true });
  await expect(owner.locator('option')).toHaveText([
    'Mọi người xử lý',
    'Chưa có người xử lý',
    'Tôi phụ trách',
    'Lan Kho',
  ]);
  await owner.selectOption({ label: 'Lan Kho' });
  await expect
    .poll(() => seen.at(-1)?.searchParams.toString())
    .toBe(`page=1&page_size=50&assigned_to=${COLLEAGUE}`);
  await expect(page.getByTestId('exception-filter-chip-owner')).toHaveText('Người xử lý: Lan Kho');
  await expect(page.getByTestId(`exception-row-${item(1).id}`)).toContainText('Lan Kho');
  await expect(page.getByLabel('Mã người xử lý')).toHaveCount(0);
});

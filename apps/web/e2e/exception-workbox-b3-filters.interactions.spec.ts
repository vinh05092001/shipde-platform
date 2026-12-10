import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { item, list, registerWorkboxHarness, serve } from './exception-workbox-fixtures';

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
  await page.getByLabel('Người xử lý', { exact: true }).selectOption('OTHER');
  await page.getByLabel('Mã người xử lý').fill('not-a-user');
  await expect(page.getByLabel('Mã người xử lý')).toHaveAccessibleDescription(
    'Nhập đúng mã định danh người xử lý.'
  );
  await expect(page.getByLabel('Mã kho')).toHaveAttribute('aria-invalid', 'true');
  await page.getByLabel('Mã kho').press('Enter');
  await expect(page.getByLabel('Mã kho')).toBeFocused();
  expect(seen.length).toBe(countBeforeInvalid);

  await page.getByLabel('Mã người xử lý').fill(OTHER_OPERATOR_ID.toUpperCase());
  await expect
    .poll(() => seen.at(-1)?.searchParams.toString())
    .toBe(`page=1&page_size=50&assigned_to=${OTHER_OPERATOR_ID}`);
  await page.getByLabel('Mã kho').fill(WH_ID.toUpperCase());
  await page.getByLabel('Mã kho').press('Enter');
  await expect
    .poll(() => seen.at(-1)?.searchParams.toString())
    .toBe(`page=1&page_size=50&warehouse_id=${WH_ID}&assigned_to=${OTHER_OPERATOR_ID}`);
  await expect(page.getByTestId(`exception-row-${item(1).id}`)).toContainText(OTHER_OPERATOR_ID);
  await expect(page.getByTestId('filter-chip-warehouse_id')).toHaveText('Kho: abcdef01');
  await expect(page.getByTestId('filter-chip-assigned_to')).toHaveText('Người xử lý: abcdef02');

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
  await expect(page.getByTestId('filter-chip-warehouse_id')).toHaveText('Kho: Kho Hà Nội');
  await expect(page.getByRole('button', { name: 'Thêm bộ lọc (1)' })).toBeVisible();
  await page.getByTestId('filter-chip-warehouse_id').click();
  await expect.poll(() => seen.at(-1)?.searchParams.toString()).toBe('page=1&page_size=50');
  await expect(page.getByLabel('Kho', { exact: true })).toHaveValue('');
});

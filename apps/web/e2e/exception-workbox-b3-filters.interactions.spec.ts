import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { item, list, registerWorkboxHarness, serve } from './exception-workbox-fixtures';

// FEAT-EXC-02 Slice B3: warehouse_id and custom operator assigned_to UUID filter controls on /exceptions.
registerWorkboxHarness();

const WH_ID = 'abcdef01-1111-4111-8111-111111111111';
const OTHER_OPERATOR_ID = 'abcdef02-9999-4999-8999-999999999999';

test('applies lowercase warehouse_id and custom owner UUID filters, rejects invalid UUIDs locally, and passes axe', async ({
  page,
}) => {
  const seen = await serve(page, {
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

  await page.getByText('Kho, tuổi và số lần giao thất bại', { exact: true }).click();
  await page.getByLabel('Mã kho').fill('WH-NOT-UUID');
  await page.getByLabel('Người xử lý', { exact: true }).selectOption('OTHER');
  await page.getByRole('button', { name: 'Áp dụng lọc nâng cao', exact: true }).click();
  await expect(page.getByLabel('Mã người xử lý')).toBeFocused();
  await expect(page.getByLabel('Mã người xử lý')).toHaveAccessibleDescription(
    'Nhập đúng mã định danh người xử lý.'
  );
  await page.getByLabel('Mã người xử lý').fill(OTHER_OPERATOR_ID.toUpperCase());
  await page.getByRole('button', { name: 'Áp dụng' }).click();
  await expect(page.getByLabel('Mã kho')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Mã kho')).toBeFocused();
  expect(seen.length).toBe(countBeforeInvalid);

  await page.getByLabel('Mã kho').fill(WH_ID.toUpperCase());
  await page.getByRole('button', { name: 'Áp dụng' }).click();

  await expect
    .poll(() => seen.at(-1)?.searchParams.toString())
    .toBe(`page=1&page_size=50&warehouse_id=${WH_ID}&assigned_to=${OTHER_OPERATOR_ID}`);
  await expect(page.getByTestId(`exception-row-${item(1).id}`)).toContainText(OTHER_OPERATOR_ID);

  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByRole('button', { name: 'Xoá bộ lọc' }).first().click();
  await expect.poll(() => seen.at(-1)?.searchParams.toString()).toBe('page=1&page_size=50');
  await expect(page.getByLabel('Mã kho')).toHaveValue('');
});

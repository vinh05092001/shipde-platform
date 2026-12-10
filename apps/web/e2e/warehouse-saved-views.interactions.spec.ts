import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { SavedListView } from '@shipde/contracts';
import { failure, id, ORIGIN, pageFor, reply, warehouse } from './warehouse-list-fixtures';
import { SCREEN, warehouseListHarness } from './warehouse-list-harness';
import { addLocationStyles } from './location-list-layout';

const harness = warehouseListHarness();
const viewsPath = '/api/v1/lists/warehouses/views';
const viewId = id(100);

test('AC-COM-02-12: reload and apply a saved warehouse filter and visible columns', async ({
  page,
}) => {
  let saved: SavedListView | null = null;
  await page.evaluate((merchantId) => {
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: merchantId, name: 'Shop mẫu' }));
  }, warehouse(1).merchant_id);
  await page.route(ORIGIN + '/api/v1/me', (route) =>
    reply(route, 200, { data: { id: 'u', role: 'OWNER' } })
  );
  await page.route(ORIGIN + '/api/v1/roles', (route) =>
    reply(route, 200, {
      data: {
        roles: [
          { id: 'r-o', code: 'OWNER', is_system: true, permissions: [{ code: 'iam:shop_config' }] },
        ],
      },
    })
  );
  await page.route(`${ORIGIN}${viewsPath}**`, async (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      saved = {
        ...request.postDataJSON(),
        id: viewId,
        list_key: 'warehouses',
        created_at: '2026-12-01T00:00:00.000Z',
      };
      return reply(route, 201, { data: saved, meta: { correlation_id: 'save' } });
    }
    if (request.method() === 'DELETE') {
      saved = null;
      return route.fulfill({ status: 204 });
    }
    if (new URL(request.url()).pathname === viewsPath) {
      return reply(route, 200, { data: saved ? [saved] : [], meta: { correlation_id: 'list' } });
    }
    return reply(route, 200, {
      data: { ...saved, query_string: 'page=1&limit=20&status=inactive' },
      meta: { correlation_id: 'apply' },
    });
  });
  harness.listHandler = (route, q) => {
    const result = pageFor(q, q.status === 'inactive' ? 2 : 45, q.status ?? 'active');
    // Distinguish the two date columns, so a created/updated binding swap fails.
    if (result.data[0]) result.data[0].updated_at = '2026-12-05T00:00:00.000Z';
    return reply(route, 200, result);
  };

  await harness.open(page);
  await expect(harness.status(page)).toHaveText('Trang 1/3 · 45 kho');
  await page.getByRole('combobox', { name: 'Trạng thái', exact: true }).selectOption('inactive');
  await expect(harness.status(page)).toHaveText('Trang 1/1 · 2 kho');
  const controls = page.getByRole('region', { name: 'Chế độ xem và cột hiển thị' });
  await controls.getByRole('button', { name: 'Chế độ xem và cột hiển thị' }).focus();
  await page.keyboard.press('Enter');
  await controls.getByRole('checkbox', { name: 'Số điện thoại' }).uncheck();
  await controls.getByRole('checkbox', { name: 'Ngày tạo' }).check();
  await controls.getByRole('textbox', { name: 'Tên chế độ xem mới' }).fill('Kho tạm ngưng');
  await controls.getByRole('button', { name: 'Lưu chế độ xem' }).click();
  await expect(controls.getByRole('status')).toHaveText('Đã lưu “Kho tạm ngưng”.');
  expect(saved).toMatchObject({ query: { status: 'inactive' } });
  expect(saved).not.toMatchObject({ columns: expect.arrayContaining(['contact_phone']) });
  await page.goto(`${ORIGIN}${SCREEN}`);
  await harness.open(page);
  await expect(harness.status(page)).toHaveText('Trang 1/3 · 45 kho');
  await controls.getByRole('button', { name: 'Chế độ xem và cột hiển thị' }).click();
  await controls.getByRole('combobox', { name: 'Chế độ xem đã lưu' }).selectOption(viewId);
  await controls.getByRole('button', { name: 'Áp dụng' }).click();
  await expect(harness.status(page)).toHaveText('Trang 1/1 · 2 kho');
  const card = page.getByTestId(`warehouse-card-${id(1)}`);
  await expect(card).not.toContainText('0901234567');
  await expect(
    page
      .getByRole('columnheader')
      .filter({ hasNotText: /^(Chọn|Thao tác)$/ })
      .last()
  ).toHaveText('Ngày tạo');
  await expect(card).toContainText('Kho số 1');
  await addLocationStyles(page);
  const fixture = warehouse(1, 'inactive');
  const values = card
    .locator('td:not(:has(input[type="checkbox"], button))')
    .locator(':scope > :not([aria-hidden="true"])');
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(card).toHaveCSS('display', width === 390 ? 'grid' : 'table-row');
    await expect(values).toHaveText([
      fixture.name,
      fixture.code,
      'Tạm ngưng',
      'Có',
      fixture.contact_name,
      fixture.address_line,
      fixture.district,
      fixture.city,
      '01/12/2026',
    ]);
    await expect(card).not.toContainText(fixture.contact_phone);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const selectWarehouse = card.getByRole('checkbox', { name: 'Chọn Kho số 1 (WH-1)' });
  await selectWarehouse.check();
  await expect(selectWarehouse).toBeChecked();
  expect(
    (
      await new AxeBuilder({ page })
        .include('section[aria-label="Chế độ xem và cột hiển thị"]')
        .analyze()
    ).violations
  ).toEqual([]);
  await controls.getByRole('button', { name: 'Xóa chế độ xem' }).click();
  await expect(controls.getByRole('status')).toHaveText('Đã xóa chế độ xem đã lưu.');
  await expect(controls.getByRole('combobox', { name: 'Chế độ xem đã lưu' })).toBeDisabled();
  await expect(card).not.toContainText('0901234567');
});

test('AC-COM-02-12: a rejected save keeps the draft and currently visible fields', async ({
  page,
}) => {
  harness.allow(page, 503);
  await page.route(`${ORIGIN}${viewsPath}`, (route) =>
    route.request().method() === 'POST'
      ? reply(route, 503, failure('SERVICE_UNAVAILABLE'))
      : reply(route, 200, { data: [], meta: { correlation_id: 'list' } })
  );
  await harness.open(page);
  await expect(harness.status(page)).toHaveText('Trang 1/3 · 45 kho');
  const controls = page.getByRole('region', { name: 'Chế độ xem và cột hiển thị' });
  await controls.getByRole('button', { name: 'Chế độ xem và cột hiển thị' }).click();
  const phone = controls.getByRole('checkbox', { name: 'Số điện thoại' });
  await phone.uncheck();
  const name = controls.getByRole('textbox', { name: 'Tên chế độ xem mới' });
  await name.fill('Không hiện số điện thoại');
  await controls.getByRole('button', { name: 'Lưu chế độ xem' }).click();
  await expect(controls.getByRole('alert')).toContainText('Không lưu được chế độ xem.');
  await expect(name).toHaveValue('Không hiện số điện thoại');
  await expect(phone).not.toBeChecked();
  await expect(page.getByTestId(`warehouse-card-${id(1)}`)).not.toContainText('0901234567');
  await expect(harness.status(page)).toHaveText('Trang 1/3 · 45 kho');
});

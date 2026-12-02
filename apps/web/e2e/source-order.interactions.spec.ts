import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';
import {
  allowHttp,
  created,
  fillOrder,
  MASKED,
  mount,
  ORDER,
  ORIGIN,
  stubCreate,
  registerOrderHarness,
  WAREHOUSES,
} from './source-order-fixtures';

registerOrderHarness();
test('AC-SRC-01-11: an operator saves the form once and the order opens', async ({ page }) => {
  await mount(page);
  const posts = await stubCreate(page, created);
  const form = await fillOrder(page);
  expect(await new AxeBuilder({ page }).include('form').analyze()).toMatchObject({
    violations: [],
  });
  await form.getByRole('button', { name: 'Lưu đơn' }).click();
  await expect(page.getByTestId('source-order-detail')).toContainText('DH-1001');
  expect(posts).toHaveLength(1);
  expect(posts[0].key).toMatch(/^[0-9a-f]{32}$/);
  expect(posts[0].body).toEqual({
    source_order_code: 'DH-1001',
    warehouse_id: WAREHOUSES[0].id,
    recipient: { name: ORDER.recipient.name, phone: '0901 234 567' },
    address: {
      line1: ' 12 Nguyễn Huệ ',
      ward: 'Bến Nghé',
      district: 'Quận 1',
      province: 'TP. Hồ Chí Minh',
    },
    items: [
      { name: 'Áo thun', sku: 'AT-01', quantity: 2 },
      { name: 'Quần jean', sku: null, quantity: 1 },
    ],
    parcels: [
      { weight_gram: 800, length_cm: 30, width_cm: 20, height_cm: 10, declared_value_vnd: 450000 },
    ],
    expected_cod_vnd: 450000,
    fee_payer: 'RECIPIENT',
    note: 'Gọi trước khi giao',
  });
  expect(new URL(page.url()).pathname).toBe(`/orders/${ORDER.id}`);
  const detail = page.getByTestId('source-order-detail');
  for (const text of ['Nhập tay', 'Quần jean', '450.000', 'Người nhận trả phí', '30 × 20 × 10 cm'])
    await expect(detail).toContainText(text);
  await page.getByRole('button', { name: 'Tạo đơn khác' }).click();
  expect(new URL(page.url()).pathname).toBe('/orders/new');
  await expect(page.getByLabel('Mã đơn nguồn')).toHaveValue('');
  await expect(page.getByLabel('Kho gửi')).toHaveValue(WAREHOUSES[0].id);
});

test('blank and non-numeric inputs are marked before anything is sent', async ({ page }) => {
  await mount(page);
  const posts = await stubCreate(page, created);
  await page.getByLabel('Kho gửi').selectOption('');
  await page.getByLabel('Tiền thu hộ COD (VND)').fill('12,5đ');
  await page.getByRole('button', { name: 'Lưu đơn' }).click();
  for (const label of [
    'Mã đơn nguồn',
    'Kho gửi',
    'Tên người nhận',
    'Tên hàng 1',
    'Khối lượng (gram)',
    'Tiền thu hộ COD (VND)',
    'Bên trả phí vận chuyển',
  ])
    await expect(page.getByLabel(label)).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByTestId('order-submit-feedback')).toContainText('Đơn chưa được gửi');
  await expect(page.getByLabel('Tiền thu hộ COD (VND)')).toHaveValue('12,5đ');
  expect(posts).toHaveLength(0);
});

test('AC-SRC-01-12: API field errors mark their inputs and every value stays', async ({ page }) => {
  allowHttp(page, 400);
  await mount(page);
  const fields = [
    { field: 'recipient.phone', code: 'INVALID', message: 'Sai định dạng' },
    { field: 'parcels[0]', code: 'INVALID', message: 'Nhập đủ dài, rộng, cao hoặc bỏ trống cả ba' },
    { field: 'items[1].quantity', code: 'INVALID', message: 'Phải là số nguyên từ 1 đến 9999' },
    { field: 'recipient.extra', code: 'INVALID', message: 'Trường không được hỗ trợ' },
  ];
  const posts = await stubCreate(
    page,
    {
      status: 400,
      json: { error: { code: 'VALIDATION_ERROR', fields }, meta: { correlation_id: 'corr-400' } },
    },
    created
  );
  const form = await fillOrder(page);
  await form.getByRole('button', { name: 'Lưu đơn' }).click();
  const feedback = page.getByTestId('order-submit-feedback');
  await expect(feedback).toContainText('API từ chối 4 trường');
  await expect(feedback).toContainText('corr-400');
  await expect(feedback).toContainText('recipient.extra');
  await expect(form.getByLabel('Số điện thoại')).toHaveAttribute('aria-invalid', 'true');
  await expect(form.getByLabel('Số lượng').nth(1)).toHaveAttribute('aria-invalid', 'true');
  await expect(form).toContainText('Nhập đủ dài, rộng, cao hoặc bỏ trống cả ba');
  await expect(form.getByLabel('Số điện thoại')).toHaveValue('0901 234 567');
  await expect(form.getByLabel('Số nhà, đường')).toHaveValue(' 12 Nguyễn Huệ ');
  await expect(form.getByLabel('Tên hàng 2')).toHaveValue('Quần jean');
  // Removing a row drops the item errors that no longer point at the right line.
  await form.getByRole('button', { name: 'Xóa dòng hàng 2' }).click();
  await expect(form.getByLabel('Tên hàng 2')).toHaveCount(0);
  await expect(form.getByRole('button', { name: 'Xóa dòng hàng 1' })).toBeDisabled();
  await form.getByLabel('Số điện thoại').fill('0901234567');
  await form.getByRole('button', { name: 'Lưu đơn' }).click();
  await expect(page.getByTestId('source-order-detail')).toBeVisible();
  expect(posts[1].key).not.toBe(posts[0].key);
});

test('an unknown outcome retries with the same key; a changed body gets a new one', async ({
  page,
}) => {
  allowHttp(page, 503, 409);
  await mount(page);
  const posts = await stubCreate(
    page,
    {
      status: 503,
      json: { error: { code: 'SERVICE_UNAVAILABLE' }, meta: { correlation_id: 'corr-503' } },
    },
    {
      status: 409,
      json: { error: { code: 'DUPLICATE_ORDER_CODE' }, meta: { correlation_id: 'corr-409' } },
    },
    created
  );
  const form = await fillOrder(page);
  const save = form.getByRole('button', { name: 'Lưu đơn' });
  await save.click();
  await expect(page.getByTestId('order-submit-feedback')).toContainText('chưa rõ đơn đã lưu');
  await save.click();
  await expect(form.getByLabel('Mã đơn nguồn')).toHaveAttribute('aria-invalid', 'true');
  expect(posts[1].key).toBe(posts[0].key);
  await form.getByLabel('Mã đơn nguồn').fill('DH-1002');
  await save.click();
  await expect(page.getByTestId('source-order-detail')).toBeVisible();
  expect(posts).toHaveLength(3);
  expect(posts[2].key).not.toBe(posts[1].key);
});

test('scope, permission, session and key conflicts each say what to do', async ({ page }) => {
  allowHttp(page, 403, 401, 409);
  await mount(page);
  const posts = await stubCreate(
    page,
    { status: 403, json: { error: { code: 'SCOPE_FORBIDDEN' }, meta: { correlation_id: 'c1' } } },
    { status: 403, json: { error: { code: 'FORBIDDEN' }, meta: { correlation_id: 'c2' } } },
    { status: 401, json: { error: { code: 'UNAUTHORIZED' }, meta: { correlation_id: 'c3' } } },
    {
      status: 409,
      json: { error: { code: 'IDEMPOTENCY_CONFLICT' }, meta: { correlation_id: 'c4' } },
    },
    created
  );
  const form = await fillOrder(page);
  const save = form.getByRole('button', { name: 'Lưu đơn' });
  const feedback = page.getByTestId('order-submit-feedback');
  await save.click();
  await expect(form.getByLabel('Kho gửi')).toHaveAttribute('aria-invalid', 'true');
  await expect(feedback).toContainText('ngoài phạm vi');
  await save.click();
  await expect(feedback).toContainText('order:view_create');
  await save.click();
  await expect(feedback).toContainText('Phiên đăng nhập đã hết hạn');
  await save.click();
  await expect(feedback).toContainText('khóa mới');
  await save.click();
  await expect(page.getByTestId('source-order-detail')).toBeVisible();
  expect(posts[4].key).not.toBe(posts[3].key);
});

test('warehouse loading: forbidden, failure with retry, and empty scope', async ({ page }) => {
  allowHttp(page, 403, 500);
  const replies = [
    { status: 403, json: { error: { code: 'FORBIDDEN' }, meta: { correlation_id: 'w403' } } },
    { status: 500, json: { error: { code: 'INTERNAL_ERROR' }, meta: { correlation_id: 'w500' } } },
    { json: { success: true, data: [] } },
  ];
  await page.route('**/api/v1/warehouses**', (route) => route.fulfill(replies.shift()!));
  await mount(page);
  await expect(page.getByTestId('order-forbidden')).toContainText('w403');
  await expect(page.getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
  await mount(page);
  await expect(page.getByTestId('order-load-error')).toContainText('w500');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('no-warehouse')).toBeVisible();
  await expect(page.getByRole('form')).toHaveCount(0);
  await page.getByRole('link', { name: 'Mở cài đặt kho hàng' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/settings/warehouses`);
});

test('order page: failure with retry, masked PII, not found and forbidden', async ({ page }) => {
  allowHttp(page, 500, 404, 403);
  const replies = [
    { status: 500, json: { error: { code: 'INTERNAL_ERROR' }, meta: { correlation_id: 'r500' } } },
    { json: { data: MASKED, meta: { correlation_id: 'r200' } } },
    {
      status: 404,
      json: { error: { code: 'RESOURCE_NOT_FOUND' }, meta: { correlation_id: 'r404' } },
    },
    { status: 403, json: { error: { code: 'FORBIDDEN' }, meta: { correlation_id: 'r403' } } },
  ];
  await page.route(`**/api/v1/orders/${ORDER.id}`, (route) => route.fulfill(replies.shift()!));
  await mount(page, ORDER.id);
  await expect(page.getByTestId('order-load-error')).toContainText('r500');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  const detail = page.getByTestId('source-order-detail');
  await expect(detail).toContainText('pii:unmask');
  await expect(detail).toContainText('090****567');
  await expect(detail).not.toContainText('Nguyễn Huệ');
  await mount(page, ORDER.id);
  await expect(page.getByTestId('order-load-error')).toContainText('Không tìm thấy đơn này');
  await mount(page, ORDER.id);
  await expect(page.getByTestId('order-forbidden')).toContainText('order:view');
  expect(replies).toHaveLength(0);
});

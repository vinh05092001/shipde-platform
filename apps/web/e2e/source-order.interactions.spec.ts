import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';
import {
  allowHttp,
  ambiguousAddress,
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
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tạo đơn');
  const posts = await stubCreate(page, created);
  const form = await fillOrder(page);
  await expect(form.getByRole('heading', { name: '1 · Người nhận' })).toBeVisible();
  await expect(form.getByRole('heading', { name: '2 · Kiện hàng' })).toBeVisible();
  await expect(form.getByRole('heading', { name: '3 · COD' })).toBeVisible();
  await expect(page.getByTestId('order-summary')).toHaveText(
    'DH-1001 · 2 mặt hàng · COD 450.000 ₫'
  );
  expect(await new AxeBuilder({ page }).include('form').analyze()).toMatchObject({
    violations: [],
  });
  await form.getByRole('button', { name: 'Lưu đơn' }).click();
  await expect(page.getByTestId('source-order-detail')).toContainText('DH-1001');
  expect(posts).toHaveLength(1);
  expect(posts[0].key).toMatch(/^[0-9a-f]{32}$/);
  expect(posts[0].body).toEqual({
    prohibited_goods_acknowledged: true,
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
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Chi tiết đơn hàng');
  await expect(detail.locator('header').getByRole('button', { name: 'Tạo vận đơn' })).toBeVisible();
  const payment = detail.getByRole('region', { name: 'Thanh toán' });
  await expect(payment).toContainText('450.000');
  await expect(payment.getByRole('group', { name: 'Thu hộ COD: 450.000 ₫' })).toBeVisible();
  await expect(payment.getByRole('group', { name: 'Giá trị khai báo: 450.000 ₫' })).toBeVisible();
  expect(
    await new AxeBuilder({ page }).include('[data-testid="source-order-detail"]').analyze()
  ).toMatchObject({ violations: [] });
  const shown = ['WH-HCM · Kho Quận 7', 'Nhập tay', 'Quần jean', '450.000', '30 × 20 × 10 cm'];
  for (const text of [...shown, 'Người nhận trả phí']) await expect(detail).toContainText(text);
  await page.getByRole('button', { name: 'Tạo đơn khác' }).click();
  expect(new URL(page.url()).pathname).toBe('/orders/new');
  await expect(page.getByLabel('Mã đơn nguồn')).toHaveValue('');
  await expect(page.getByLabel('Kho gửi')).toHaveValue(WAREHOUSES[0].id);
});

test('blank and non-numeric inputs are marked before anything is sent', async ({ page }) => {
  await mount(page);
  const posts = await stubCreate(page, created);
  await page.getByLabel('Kho gửi').selectOption('');
  await page.getByLabel('COD (VND)').fill('12,5');
  await page.getByLabel('Số lượng').fill('1.5');
  await page.getByRole('button', { name: 'Lưu đơn' }).click();
  await expect(page.getByLabel('Mã đơn nguồn')).toBeFocused();
  for (const label of [
    'Tôi xác nhận hàng gửi không thuộc danh mục hàng cấm.',
    'Mã đơn nguồn',
    'Kho gửi',
    'Tên người nhận',
    'Phường/Xã',
    'Quận/Huyện',
    'Tỉnh/Thành phố',
    'Tên hàng 1',
    'Khối lượng (gram)',
    'COD (VND)',
    'Số lượng',
    'Bên trả phí',
  ])
    await expect(page.getByLabel(label)).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByTestId('order-submit-feedback')).toContainText('Đơn chưa được gửi');
  await expect(page.getByLabel('COD (VND)')).toHaveValue('12,5');
  expect(posts).toHaveLength(0);
});

test('a rejected manual address can be confirmed and rechecked after a reference change', async ({
  page,
}) => {
  allowHttp(page, 400);
  await mount(page);
  const refusal = (field: string, code: string) => ({
    status: 400,
    json: { error: { code: 'VALIDATION_ERROR', fields: [{ field, code }] } },
  });
  const posts = await stubCreate(
    page,
    refusal('address.canonical', 'CONFIRMATION_REQUIRED'),
    refusal('address.canonical.reference_version', 'REFERENCE_CHANGED'),
    created
  );
  let version = 'ref-1';
  const previews: unknown[] = [];
  let releasePreview!: () => void;
  const firstPreview = new Promise<void>((resolve) => {
    releasePreview = resolve;
  });
  await page.route('**/api/v1/addresses/normalize/preview', async (route) => {
    const input = route.request().postDataJSON();
    previews.push(input);
    if (previews.length === 1) await firstPreview;
    const data = ambiguousAddress(version);
    return route.fulfill({
      json: {
        data: input.district
          ? {
              ...data,
              status: 'NOT_FOUND',
              unmatched_level: 'DISTRICT',
              requires_confirmation: false,
              candidates: [],
            }
          : data,
      },
    });
  });
  const form = await fillOrder(page);
  const save = form.getByRole('button', { name: 'Lưu đơn' });
  await save.click();
  await expect(form).toContainText('Kiểm tra địa chỉ và xác nhận một kết quả');
  expect(posts[0].body.address).not.toHaveProperty('canonical');
  for (const current of ['ref-1', 'ref-2']) {
    version = current;
    await form.getByRole('button', { name: 'Kiểm tra địa chỉ' }).click();
    if (current === 'ref-1') {
      await expect(save).toBeDisabled();
      releasePreview();
    }
    const option = form.getByRole('radio', { name: /Xã Bến Nghé/ });
    await expect(option).not.toBeChecked();
    await option.check();
    await save.click();
    expect(posts).toHaveLength(current === 'ref-1' ? 1 : 2);
    await form.getByRole('button', { name: 'Xác nhận địa chỉ' }).click();
    await expect(form.getByTestId('recipient-confirmed')).toContainText(current);
    await save.click();
    if (current === 'ref-1') {
      await expect(form).toContainText('Danh mục địa chỉ đã thay đổi');
      await expect(form.getByTestId('recipient-confirmed')).toHaveCount(0);
      await expect(form.getByLabel('Quận/Huyện')).toHaveValue('Quận 1');
      await expect(form.getByLabel('Tên hàng 2')).toHaveValue('Quần jean');
    }
  }
  await expect(page.getByTestId('source-order-detail')).toBeVisible();
  const units = { province: 'TP. Hồ Chí Minh', ward: 'Bến Nghé' };
  expect(previews).toEqual([
    { ...units, district: 'Quận 1' },
    units,
    { ...units, district: 'Quận 1' },
    units,
  ]);
  for (const [index, post] of posts.slice(1).entries()) {
    expect(post.body).toEqual({
      ...posts[0].body,
      address: {
        ...ORDER.address,
        canonical: {
          reference_version: `ref-${index + 1}`,
          province_code: '79',
          district_code: null,
          ward_code: '26735',
        },
      },
    });
    expect(post.key).not.toBe(posts[index].key);
  }
});

test('AC-SRC-01-12: API field errors mark their inputs and every value stays', async ({ page }) => {
  allowHttp(page, 400);
  await mount(page);
  const fields = [
    { field: 'recipient.phone', code: 'INVALID', message: 'SERVER-TEXT-1' },
    { field: 'parcels[0]', code: 'INVALID', message: 'SERVER-TEXT-2' },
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
  await expect(feedback).toContainText('Có 4 trường chưa hợp lệ');
  await expect(feedback).toContainText('Thông tin bổ sung: Giá trị không hợp lệ.');
  await expect(feedback).not.toContainText('recipient.extra');
  await expect(feedback.getByText('corr-400', { exact: true })).toBeHidden();
  await expect(form.getByLabel('Số điện thoại')).toHaveAttribute('aria-invalid', 'true');
  await expect(form.getByLabel('Số điện thoại')).toBeFocused();
  await feedback.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(feedback.getByText('corr-400', { exact: true })).toBeVisible();
  await expect(form.getByLabel('Số lượng').nth(1)).toHaveAttribute('aria-invalid', 'true');
  await expect(form).toContainText('Nhập đủ dài, rộng, cao hoặc bỏ trống cả ba');
  await expect(form).toContainText('bắt đầu bằng 0 hoặc +84');
  await expect(page.locator('body')).not.toContainText('SERVER-TEXT');
  for (const label of ['Dài (cm)', 'Rộng (cm)', 'Cao (cm)']) {
    await expect(form.getByLabel(label)).toHaveAttribute('aria-invalid', 'true');
    await expect(form.getByLabel(label)).toHaveAccessibleDescription(/Nhập đủ dài, rộng, cao/);
  }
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
  await expect(feedback).toContainText('Bạn cần quyền tạo đơn hàng.');
  await expect(feedback).not.toContainText('order:view_create');
  await save.click();
  await expect(feedback).toContainText('Phiên đăng nhập đã hết hạn');
  const popup = page.waitForEvent('popup');
  await feedback.getByRole('link', { name: 'Mở trang đăng nhập ở tab mới' }).click();
  expect(new URL((await popup).url()).pathname).toBe('/');
  await expect(form.getByLabel('Tên hàng 2')).toHaveValue('Quần jean');
  await save.click();
  await expect(feedback).toContainText('khóa mới');
  await save.click();
  await expect(page.getByTestId('source-order-detail')).toBeVisible();
  expect(posts[4].key).not.toBe(posts[3].key);
});

test('the sender warehouse starts at the profile default, else the shop default', async ({
  page,
}) => {
  await page.route('**/api/v1/me/preferences', (route) =>
    route.fulfill({ json: { data: { default_warehouse_id: WAREHOUSES[1].id } } })
  );
  await mount(page);
  await expect(page.getByLabel('Kho gửi', { exact: true })).toHaveValue(WAREHOUSES[1].id);
  allowHttp(page, 500);
  await page.route('**/api/v1/me/preferences', (route) =>
    route.fulfill({ status: 500, json: { error: { code: 'INTERNAL_ERROR' } } })
  );
  await mount(page);
  await expect(page.getByLabel('Kho gửi', { exact: true })).toHaveValue(WAREHOUSES[0].id);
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
  const forbidden = page.getByTestId('order-forbidden');
  await expect(forbidden.getByText('w403', { exact: true })).toBeHidden();
  await forbidden.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(forbidden.getByText('w403', { exact: true })).toBeVisible();
  await expect(forbidden).toContainText('w403');
  await expect(page.getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
  await mount(page);
  const failure = page.getByTestId('order-load-error');
  await expect(failure.getByText('w500', { exact: true })).toBeHidden();
  await failure.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(failure.getByText('w500', { exact: true })).toBeVisible();
  await expect(failure).toContainText('w500');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('no-warehouse')).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Chưa có kho gửi đang hoạt động.' })
  ).toBeVisible();
  await expect(page.getByRole('form')).toHaveCount(0);
  await page.getByRole('link', { name: 'Quản lý kho' }).click();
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
  await expect(page.getByText('r500', { exact: true })).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(page.getByText('r500', { exact: true })).toBeVisible();
  await expect(page.getByTestId('order-load-error')).toContainText('r500');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  const detail = page.getByTestId('source-order-detail');
  await expect(detail).toContainText(
    'Số điện thoại và địa chỉ đang được che theo quyền xem của bạn.'
  );
  await expect(detail).toContainText('090****567');
  await expect(detail).toContainText('WH-HCM · Kho Quận 7');
  await expect(detail).not.toContainText('Nguyễn Huệ');
  await expect(detail.locator('header')).toContainText('Chưa cập nhật vận chuyển');
  await expect(detail.locator('time')).toHaveText('15:00 02/12/2026');
  await mount(page, ORDER.id);
  await expect(page.getByTestId('order-load-error')).toContainText('Không tìm thấy đơn này');
  await mount(page, ORDER.id);
  await expect(page.getByTestId('order-forbidden')).toContainText(
    'Liên hệ chủ shop để được cấp quyền xem đơn hàng.'
  );
  expect(replies).toHaveLength(0);
});

test('a synchronized shipment status shows its recorded time and a denied warehouse lookup hides its identifier', async ({
  page,
}) => {
  allowHttp(page, 403);
  await page.route(`**/api/v1/orders/${ORDER.id}`, (route) =>
    route.fulfill({
      json: {
        data: {
          ...ORDER,
          shipping_status: 'CANCELLED',
          shipping_status_at: '2026-12-03T01:02:00Z',
        },
      },
    })
  );
  await page.route(`**/api/v1/warehouses/${WAREHOUSES[0].id}`, (route) =>
    route.fulfill({ status: 403, json: {} })
  );
  await mount(page, ORDER.id);
  const detail = page.getByTestId('source-order-detail');
  await expect(detail.locator('header')).toContainText('Đã huỷ');
  await expect(detail.getByRole('region', { name: 'Lịch sử đơn hàng' })).toContainText(
    '08:02 03/12/2026'
  );
  await expect(detail).toContainText('Chưa có tên kho');
  await expect(detail).not.toContainText(WAREHOUSES[0].id);
});

test('editing is locked while a save is pending, so errors mark the rows sent', async ({
  page,
}) => {
  allowHttp(page, 400);
  await mount(page);
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  await page.route('**/api/v1/orders', async (route) => {
    await held;
    const fields = [{ field: 'items[1].quantity', code: 'INVALID', message: 'x' }];
    await route.fulfill({ status: 400, json: { error: { code: 'VALIDATION_ERROR', fields } } });
  });
  const form = await fillOrder(page);
  await form.getByRole('button', { name: 'Lưu đơn' }).click();
  await expect(form.getByRole('button', { name: 'Xóa dòng hàng 1' })).toBeDisabled();
  await expect(form.getByLabel('Tên hàng 2')).toBeDisabled();
  release();
  await expect(form.getByLabel('Số lượng').nth(1)).toHaveAttribute('aria-invalid', 'true');
  await expect(form.getByLabel('Tên hàng 2')).toBeEnabled();
});

test('leaving a dirty form asks first; cancelling keeps the draft', async ({ page }) => {
  await mount(page);
  await page.getByLabel('Mã đơn nguồn').fill('DH-1001');
  await page.evaluate(() => {
    const link = Object.assign(document.createElement('a'), { href: '/settings/warehouses' });
    document.body.append(Object.assign(link, { textContent: 'Kho hàng' }));
  });
  await page.getByRole('link', { name: 'Kho hàng' }).click();
  const dialog = page.getByRole('dialog', { name: 'Đơn chưa được lưu' });
  await dialog.getByRole('button', { name: 'Tiếp tục nhập' }).click();
  await expect(page.getByLabel('Mã đơn nguồn')).toHaveValue('DH-1001');
  await page.getByRole('link', { name: 'Kho hàng' }).click();
  await dialog.getByRole('button', { name: 'Rời trang' }).click();
  await expect(page).toHaveURL(ORIGIN + '/settings/warehouses');
});

test('failures keep a lookup id: header on a non-JSON reply, request id without one', async ({
  page,
}) => {
  allowHttp(page, 502, 0);
  await mount(page);
  const posts = await stubCreate(
    page,
    { status: 502, headers: { 'x-correlation-id': 'hdr-502' }, body: 'Bad gateway' },
    'abort'
  );
  const form = await fillOrder(page);
  const feedback = page.getByTestId('order-submit-feedback');
  await form.getByRole('button', { name: 'Lưu đơn' }).click();
  await expect(feedback.getByText('hdr-502', { exact: true })).toBeHidden();
  await feedback.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(feedback).toContainText('Mã tra cứu: hdr-502');
  await expect(feedback.getByText('hdr-502', { exact: true })).toBeVisible();
  await form.getByRole('button', { name: 'Lưu đơn' }).click();
  await expect(feedback).toContainText('Chưa nhận được phản hồi');
  await expect(feedback.getByText(posts[1].key ?? '', { exact: true })).toBeHidden();
  await feedback.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(feedback).toContainText(`Mã yêu cầu: ${posts[1].key}`);
  await expect(feedback.getByText(posts[1].key ?? '', { exact: true })).toBeVisible();
});

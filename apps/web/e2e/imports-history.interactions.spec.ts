import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  allowStatuses,
  API_PREFIX,
  detailEnvelope,
  errorEnvelope,
  historyEnvelope,
  makeSummary,
  mountScreen,
  ORIGIN,
  registerImportsHarness,
  stubAccess,
  stubHistory,
  stubUpload,
  TEMPLATE_URL,
} from './imports-support';

// FEAT-COM-04 Slice B1b: history list with the permission pre-gate (AC-COM-04-10a) and the
// authenticated template download (AC-COM-04-10b).
registerImportsHarness();

const staged = makeSummary({ id: '11111111-1111-4111-8111-1111111110a1' });
const blocked = makeSummary({
  id: '11111111-1111-4111-8111-1111111110a2',
  file_name: 'branches-old.csv',
  status: 'BLOCKED',
  revision: 1,
  total_rows: 4,
  valid_rows: 1,
  error_rows: 3,
  warning_rows: 0,
});

test('AC-COM-04-12a: warehouse selection loads its history and downloads its CSV template', async ({
  page,
}) => {
  const warehouse = makeSummary({ template_type: 'warehouses', file_name: 'kho-hang.csv' });
  const uploads = await stubUpload(page, {
    current: (route) => route.fulfill(detailEnvelope(warehouse, [warehouse], 202)),
  });
  await page.route(
    new RegExp('/imports\\?template_type=warehouses&limit=20&offset=0$'),
    (route) => {
      expect(route.request().headers().authorization).toBe('Bearer warehouse-token');
      return route.fulfill({ json: historyEnvelope([warehouse]) });
    }
  );
  await page.route(`${API_PREFIX}/templates/warehouses?format=csv`, (route) => {
    expect(route.request().headers().authorization).toBe('Bearer warehouse-token');
    return route.fulfill({ contentType: 'text/csv', body: 'code,name,district,city\n' });
  });
  await page.route(`${API_PREFIX}/${warehouse.id}`, (route) =>
    route.fulfill(detailEnvelope(warehouse))
  );
  await page.route(
    (url) => url.pathname === `/api/v1/imports/${warehouse.id}/rows`,
    (route) =>
      route.fulfill({
        json: {
          success: true,
          data: [],
          meta: { total: 0, page: 1, limit: 50, correlation_id: 'corr-rows' },
        },
      })
  );
  await mountScreen(page, 'warehouse-token');
  await page.getByLabel('Loại dữ liệu').selectOption('warehouses', { timeout: 5000 });
  await expect(page.getByRole('heading', { name: 'Lịch sử nhập kho hàng' })).toBeVisible();
  await expect(page.getByTestId('import-history-row')).toHaveText(/kho-hang\.csv/);
  await expect(page.getByLabel('Chọn tệp CSV kho hàng')).toBeEnabled();
  const download = page.waitForEvent('download');
  await page.getByTestId('template-download-button').click();
  expect((await download).suggestedFilename()).toBe('warehouses-template.csv');
  await page.getByLabel('Chọn tệp CSV kho hàng').setInputFiles({
    name: 'kho-hang.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('code,name,district,city\nHCM,Kho,District,City\n'),
  });
  await page.getByTestId('upload-submit-button').click();
  await expect(page.getByTestId('upload-status')).toHaveText('Đã tiếp nhận tệp CSV kho hàng.');
  expect(uploads).toHaveLength(1);
  expect(uploads[0].body.template_type).toBe('warehouses');
  expect(uploads[0].auth).toBe('Bearer warehouse-token');
  await page.getByTestId('import-history-open').click();
  await expect(page.getByTestId('import-detail-note')).toContainText(
    'chưa có kho hàng nào thay đổi'
  );
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await page.getByLabel('Loại dữ liệu').selectOption('branches');
  await expect(page.getByTestId('import-history-empty')).toContainText(
    'Chưa có lượt nhập chi nhánh'
  );
  await expect(page.getByText('kho-hang.csv', { exact: true })).toHaveCount(0);
});

test('AC-COM-04-10a: lists imports newest first with status labels and totals', async ({
  page,
}) => {
  const tokens = await stubHistory(page, () => ({
    status: 200,
    json: historyEnvelope([staged, blocked]),
  }));
  await mountScreen(page, 'history-token');
  const rows = page.getByTestId('import-history-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText('chi-nhanh-thang-12.csv');
  await expect(rows.nth(0)).toContainText('Sẵn sàng áp dụng');
  await expect(rows.nth(1)).toContainText('branches-old.csv');
  await expect(rows.nth(1)).toContainText('Bị chặn do lỗi');
  await expect(rows.nth(1).locator('td').nth(5)).toHaveText('3');
  expect(tokens[0]).toBe('Bearer history-token');
  await expect(page.getByTestId('imports-forbidden')).toHaveCount(0);
});

test('AC-COM-04-10a: an empty history names the next actions', async ({ page }) => {
  await mountScreen(page);
  const empty = page.getByTestId('import-history-empty');
  await expect(empty).toContainText('Chưa có lượt nhập chi nhánh nào.');
  await expect(empty).toContainText('tải tệp mẫu CSV');
  await expect(page.getByTestId('template-download-button')).toBeEnabled();
  await expect(page.getByLabel('Chọn tệp CSV chi nhánh')).toBeEnabled();
});

test('moves between branch import history pages without mixing their rows', async ({ page }) => {
  const first = Array.from({ length: 20 }, (_, i) =>
    makeSummary({
      id: '11111111-1111-4111-8111-' + String(i + 1).padStart(12, '0'),
      file_name: `branches-page-one-${i + 1}.csv`,
    })
  );
  const offsets: string[] = [];
  await page.route(/\/api\/v1\/imports\?template_type=branches/, async (route) => {
    const offset = new URL(route.request().url()).searchParams.get('offset') ?? '';
    offsets.push(offset);
    const entries = offset === '0' ? first : [blocked];
    const body = historyEnvelope(entries);
    await route.fulfill({ json: { ...body, meta: { ...body.meta, total: 21 } } });
  });
  await mountScreen(page);
  const history = page.getByRole('region', { name: 'Lịch sử nhập chi nhánh' });
  await expect(history.getByTestId('import-history-row')).toHaveCount(20);
  await history.getByRole('button', { name: 'Trang sau' }).click();
  await expect(history.getByText('Trang 2 / 2')).toBeVisible();
  await expect(history.getByTestId('import-history-row')).toHaveCount(1);
  await expect(history.getByText('branches-old.csv')).toBeVisible();
  await expect(history.getByRole('button', { name: 'Trang sau' })).toBeDisabled();
  await history.getByRole('button', { name: 'Trang trước' }).click();
  await expect(history.getByText('Trang 1 / 2')).toBeVisible();
  await expect(history.getByTestId('import-history-row')).toHaveCount(20);
  expect(offsets).toEqual(['0', '20', '0']);
});

for (const status of [500, 503]) {
  test(`AC-COM-04-10a: a ${status} shows an error with retry and correlation id`, async ({
    page,
  }) => {
    allowStatuses(page, status);
    await stubHistory(page, (call) =>
      call === 1
        ? errorEnvelope(status, 'INTERNAL_ERROR', `corr-${status}`)
        : { status: 200, json: historyEnvelope([staged]) }
    );
    await mountScreen(page);
    const error = page.getByTestId('import-history-error');
    await expect(error).toContainText(`HTTP ${status}`);
    await expect(error).toContainText(`corr-${status}`);
    await expect(error).not.toContainText('BACKEND_DIAGNOSTIC_SECRET_TEXT');
    await error.getByRole('button', { name: 'Thử lại' }).click();
    await expect(page.getByTestId('import-history-row')).toHaveCount(1);
    await expect(page.getByTestId('import-history-error')).toHaveCount(0);
  });
}

test('AC-COM-04-10a: without iam:shop_config the pre-gate shows the forbidden state', async ({
  page,
}) => {
  await stubAccess(page, ['iam:view_dashboard']);
  const tokens = await stubHistory(page, () => ({ status: 200, json: historyEnvelope([staged]) }));
  await mountScreen(page);
  await expect(page.getByTestId('imports-forbidden')).toContainText('iam:shop_config');
  await expect(page.getByLabel('Chọn tệp CSV chi nhánh')).toBeDisabled();
  await expect(page.getByTestId('import-history')).toHaveCount(0);
  await expect(page.getByTestId('template-download-button')).toHaveCount(0);
  expect(tokens).toHaveLength(0);
});

test('AC-COM-04-10a: a 403 from the list shows the forbidden state with its correlation id', async ({
  page,
}) => {
  allowStatuses(page, 403);
  await stubHistory(page, () => errorEnvelope(403, 'FORBIDDEN', 'corr-list-403'));
  await mountScreen(page);
  const forbidden = page.getByTestId('imports-forbidden');
  await expect(forbidden).toContainText('corr-list-403');
  await expect(page.getByLabel('Chọn tệp CSV chi nhánh')).toBeDisabled();
});

test('AC-COM-04-10a: a 401 from the pre-gate shows session-expired guidance', async ({ page }) => {
  allowStatuses(page, 401);
  await page.route(`${ORIGIN}/api/v1/me`, (route) =>
    route.fulfill(errorEnvelope(401, 'SESSION_INVALID', 'corr-me-401'))
  );
  await mountScreen(page);
  const guidance = page.getByTestId('imports-unauthorized');
  await expect(guidance).toContainText('Phiên đăng nhập đã hết hạn');
  await expect(guidance).toContainText('corr-me-401');
  await expect(guidance.getByRole('link', { name: 'Đăng nhập lại' })).toBeVisible();
});

test('AC-COM-04-10b: the template downloads with the bearer token as branches-template.csv', async ({
  page,
}) => {
  const auth: string[] = [];
  await page.route(TEMPLATE_URL, (route) => {
    auth.push(route.request().headers().authorization ?? '');
    return route.fulfill({
      status: 200,
      contentType: 'text/csv',
      body: 'branch_code,branch_name\nHN01,Ha Noi\n',
    });
  });
  await mountScreen(page, 'template-token');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('template-download-button').click(),
  ]);
  expect(download.suggestedFilename()).toBe('branches-template.csv');
  const path = await download.path();
  expect(readFileSync(path, 'utf8')).toBe('branch_code,branch_name\nHN01,Ha Noi\n');
  expect(auth).toEqual(['Bearer template-token']);
  await expect(page.getByTestId('template-download-status')).toContainText('branches-template.csv');
});

test('AC-COM-04-10b: a failed download shows the correlation id and no success text', async ({
  page,
}) => {
  allowStatuses(page, 500);
  await page.route(TEMPLATE_URL, (route) =>
    route.fulfill(errorEnvelope(500, 'INTERNAL_ERROR', 'corr-template-500'))
  );
  await mountScreen(page);
  await page.getByTestId('template-download-button').click();
  const error = page.getByTestId('template-download-error');
  await expect(error).toContainText('corr-template-500');
  await expect(error).not.toContainText('BACKEND_DIAGNOSTIC_SECRET_TEXT');
  await expect(page.getByTestId('template-download-status')).toHaveCount(0);
});

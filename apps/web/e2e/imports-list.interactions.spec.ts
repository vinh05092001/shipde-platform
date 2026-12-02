import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import {
  API_PREFIX,
  allowStatuses,
  errorEnvelope,
  listEnvelope,
  makeSummary,
  mountScreen,
  registerImportsHarness,
} from './imports-support';

registerImportsHarness();

test('AC-COM-04-10a: list with paging, empty state, 503 recovery, 403 forbidden, and 401 session expired', async ({
  page,
}) => {
  const offsets: string[] = [];
  const authHeaders: Array<string | undefined> = [];
  const page1Items = [
    makeSummary({
      id: '11111111-1111-4111-8111-111111111101',
      file_name: 'chi-nhanh-moi-nhat.csv',
      revision: 3,
      status: 'BLOCKED',
      total_rows: 12,
      valid_rows: 10,
      error_rows: 2,
      warning_rows: 0,
    }),
    makeSummary({
      id: '11111111-1111-4111-8111-111111111102',
      file_name: 'chi-nhanh-truoc.csv',
      revision: 2,
      status: 'STAGED',
      total_rows: 5,
      valid_rows: 5,
      error_rows: 0,
      warning_rows: 0,
    }),
  ];
  const page2Items = [
    makeSummary({
      id: '11111111-1111-4111-8111-111111111103',
      file_name: 'chi-nhanh-trang-2.csv',
      revision: 1,
      status: 'PROMOTED',
      total_rows: 8,
      valid_rows: 8,
      error_rows: 0,
      warning_rows: 0,
    }),
  ];

  await page.route(`${API_PREFIX}?*`, (route) => {
    const url = new URL(route.request().url());
    expect(url.searchParams.get('template_type')).toBe('branches');
    expect(url.searchParams.get('limit')).toBe('20');
    const offset = url.searchParams.get('offset') ?? '0';
    offsets.push(offset);
    authHeaders.push(route.request().headers()['authorization']);
    return route.fulfill(
      offset === '20' ? listEnvelope(page2Items, 25) : listEnvelope(page1Items, 25)
    );
  });

  await mountScreen(page);
  await expect(page.getByText('chi-nhanh-moi-nhat.csv')).toBeVisible();
  await expect(page.getByText('Bị chặn do lỗi')).toBeVisible();
  await expect(page.getByText('Sẵn sàng áp dụng')).toBeVisible();
  expect(authHeaders[0]).toBe('Bearer test-token');

  expect((await new AxeBuilder({ page }).include('#root').analyze()).violations).toEqual([]);

  await page.getByTestId('imports-list-next').click();
  await expect(page.getByText('chi-nhanh-trang-2.csv')).toBeVisible();
  await expect(page.getByText('Đã áp dụng')).toBeVisible();
  await page.getByTestId('imports-list-prev').click();
  await expect(page.getByText('chi-nhanh-moi-nhat.csv')).toBeVisible();
  expect(offsets).toEqual(['0', '20', '0']);

  // Empty state
  await page.unroute(`${API_PREFIX}?*`);
  await page.route(`${API_PREFIX}?*`, (route) => route.fulfill(listEnvelope([], 0)));
  await mountScreen(page);
  await expect(page.getByTestId('imports-list-empty')).toBeVisible();
  await expect(page.getByTestId('imports-list-empty')).toContainText('Tải tệp mẫu');

  // 503 error + retry recovery
  allowStatuses(page, 503, 403, 401);
  let listAttempts = 0;
  await page.unroute(`${API_PREFIX}?*`);
  await page.route(`${API_PREFIX}?*`, (route) => {
    listAttempts += 1;
    if (listAttempts === 1) {
      return route.fulfill(errorEnvelope(503, 'SERVICE_UNAVAILABLE', 'corr-list-503'));
    }
    return route.fulfill(listEnvelope(page1Items, 2));
  });
  await mountScreen(page);
  const errBox = page.getByTestId('imports-list-error');
  await expect(errBox).toBeVisible();
  await expect(errBox).toContainText('corr-list-503');
  await expect(errBox).toContainText('Không có dữ liệu nào bị thay đổi');
  await expect(errBox).not.toContainText('BACKEND_DIAGNOSTIC_SECRET_TEXT');
  await errBox.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByText('chi-nhanh-moi-nhat.csv')).toBeVisible();

  // 403 forbidden dedicated state
  await page.unroute(`${API_PREFIX}?*`);
  await page.route(`${API_PREFIX}?*`, (route) =>
    route.fulfill(errorEnvelope(403, 'FORBIDDEN', 'corr-list-403'))
  );
  await mountScreen(page);
  const forbidden = page.getByTestId('imports-forbidden');
  await expect(forbidden).toBeVisible();
  await expect(forbidden).toContainText('iam:shop_config');
  await expect(forbidden).not.toContainText('BACKEND_DIAGNOSTIC_SECRET_TEXT');
  await expect(forbidden.getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
  await expect(page.getByTestId('upload-submit-button')).toBeDisabled();
  await expect(page.getByLabel('Chọn tệp CSV chi nhánh')).toBeDisabled();
  expect((await new AxeBuilder({ page }).include('#root').analyze()).violations).toEqual([]);

  // 401 session expired guidance with login link
  await page.unroute(`${API_PREFIX}?*`);
  await page.route(`${API_PREFIX}?*`, (route) =>
    route.fulfill(errorEnvelope(401, 'SESSION_EXPIRED', 'corr-list-401'))
  );
  await mountScreen(page);
  const unauth = page.getByTestId('imports-unauthorized');
  await expect(unauth).toBeVisible();
  await expect(unauth.getByRole('link', { name: /Đăng nhập lại/i })).toHaveAttribute(
    'href',
    '/login'
  );
  await expect(unauth).not.toContainText('BACKEND_DIAGNOSTIC_SECRET_TEXT');
});

test('AC-COM-04-10b: authenticated template download succeeds and failure shows correlation id without success text', async ({
  page,
}) => {
  allowStatuses(page, 500);
  await page.route(`${API_PREFIX}?*`, (route) => route.fulfill(listEnvelope([], 0)));
  let templateCalls = 0;
  let capturedAuth: string | undefined;
  await page.route(`${API_PREFIX}/templates/branches?format=csv`, (route) => {
    templateCalls += 1;
    capturedAuth = route.request().headers()['authorization'];
    if (templateCalls === 1) {
      return route.fulfill({
        status: 200,
        contentType: 'text/csv; charset=utf-8',
        body: 'branch_code,branch_name\nBR-01,Chi nhanh 1\n',
      });
    }
    return route.fulfill(errorEnvelope(500, 'TEMPLATE_ERROR', 'corr-tpl-500'));
  });

  await mountScreen(page);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('download-template-button').click(),
  ]);
  expect(download.suggestedFilename()).toBe('branches-template.csv');
  expect(capturedAuth).toBe('Bearer test-token');
  await expect(page.getByTestId('template-download-status')).toContainText('branches-template.csv');
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __revokedUrls: string[] }).__revokedUrls.length)
    )
    .toBeGreaterThan(0);

  // Failure path: must show correlation id and never show success message
  await page.getByTestId('download-template-button').click();
  await expect(page.getByTestId('template-download-error')).toContainText('corr-tpl-500');
  await expect(page.getByTestId('template-download-error')).not.toContainText(
    'BACKEND_DIAGNOSTIC_SECRET_TEXT'
  );
  await expect(page.getByTestId('template-download-status')).toHaveCount(0);
});

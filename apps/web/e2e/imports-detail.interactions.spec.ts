import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import {
  API_PREFIX,
  FULL_HASH,
  SECRET_RAW_ADDRESS,
  SECRET_RAW_PHONE,
  detailEnvelope,
  listEnvelope,
  makeRow,
  makeSummary,
  mountScreen,
  registerImportsHarness,
  rowsEnvelope,
} from './imports-support';

registerImportsHarness();

test('AC-COM-04-10d: VALIDATING detail manually refreshes to BLOCKED, STAGED revision has plain note and no promote button', async ({
  page,
}) => {
  const impValidating = makeSummary({
    id: '11111111-1111-4111-8111-111111111301',
    file_name: 'chi-nhanh-rev2.csv',
    status: 'VALIDATING',
    revision: 2,
    total_rows: 0,
    valid_rows: 0,
    error_rows: 0,
    warning_rows: 0,
  });
  const impBlocked = makeSummary({
    ...impValidating,
    status: 'BLOCKED',
    total_rows: 15,
    valid_rows: 12,
    error_rows: 2,
    warning_rows: 1,
  });
  const impStaged = makeSummary({
    id: '11111111-1111-4111-8111-111111111300',
    file_name: 'chi-nhanh-rev1.csv',
    status: 'STAGED',
    revision: 1,
    total_rows: 10,
    valid_rows: 10,
    error_rows: 0,
    warning_rows: 0,
  });

  let detailCalls = 0;
  await page.route(`${API_PREFIX}?*`, (route) =>
    route.fulfill(listEnvelope([impValidating, impStaged], 2))
  );
  await page.route(`${API_PREFIX}/${impValidating.id}`, (route) => {
    detailCalls += 1;
    const current = detailCalls === 1 ? impValidating : impBlocked;
    return route.fulfill(detailEnvelope(current, [current, impStaged]));
  });
  await page.route(`${API_PREFIX}/${impStaged.id}`, (route) =>
    route.fulfill(detailEnvelope(impStaged, [impBlocked, impStaged]))
  );
  await page.route(`${API_PREFIX}/*/rows?*`, (route) => route.fulfill(rowsEnvelope([], 0, 1, 50)));

  await mountScreen(page);
  await page.getByTestId(`open-import-${impValidating.id}`).click();
  const detail = page.getByTestId('import-detail-panel');
  await expect(detail).toContainText('Đang kiểm tra');
  await expect(detail.getByTestId('import-file-hash')).toHaveAttribute(
    'aria-label',
    expect.stringContaining(FULL_HASH)
  );
  await expect(detail.getByTestId('import-file-hash')).toContainText('a1b2c3d4…9abcdef0');
  await expect(detail.getByRole('button', { name: /promote|áp dụng/i })).toHaveCount(0);

  // No automatic background polling
  await page.waitForTimeout(250);
  expect(detailCalls).toBe(1);

  // Manual refresh updates VALIDATING -> BLOCKED
  await detail.getByTestId('refresh-import-button').click();
  await expect(detail).toContainText('Bị chặn do lỗi');
  await expect(detail.getByTestId('import-blocked-notice')).toBeVisible();
  await expect(detail.getByTestId('count-total-rows')).toHaveText('15');
  await expect(detail.getByTestId('count-error-rows')).toHaveText('2');
  await expect(detail.getByRole('button', { name: /promote|áp dụng/i })).toHaveCount(0);

  // Switch to STAGED revision from revisions list
  await detail.getByTestId(`open-revision-${impStaged.id}`).click();
  await expect(detail).toContainText('Sẵn sàng áp dụng');
  await expect(detail.getByTestId('promotion-deferred-note')).toBeVisible();
  await expect(detail.getByRole('button', { name: /promote|áp dụng/i })).toHaveCount(0);
  expect((await new AxeBuilder({ page }).include('#root').analyze()).violations).toEqual([]);
});

test('AC-COM-04-10e: row results filter, paging, stale response dropped, and raw/normalized data never rendered', async ({
  page,
}) => {
  const impBlocked = makeSummary({
    id: '11111111-1111-4111-8111-111111111401',
    file_name: 'chi-nhanh-co-loi.csv',
    status: 'BLOCKED',
    revision: 5,
    total_rows: 60,
    valid_rows: 50,
    error_rows: 8,
    warning_rows: 2,
  });
  const errorRowPage1 = makeRow({
    id: '33333333-3333-4333-8333-333333333401',
    import_id: impBlocked.id,
    row_number: 2,
    status: 'ERROR',
    scope_identifier: 'BR-ERR-01',
    issues: [
      {
        field: 'branch_code',
        code: 'DUPLICATE_BRANCH_CODE',
        severity: 'BLOCKING',
        message: 'Mã chi nhánh bị trùng trong tệp',
      },
    ],
  });
  const errorRowPage2 = makeRow({
    id: '33333333-3333-4333-8333-333333333402',
    import_id: impBlocked.id,
    row_number: 51,
    status: 'ERROR',
    scope_identifier: 'BR-ERR-51',
    issues: [
      {
        field: 'city',
        code: 'REQUIRED',
        severity: 'BLOCKING',
        message: 'Thiếu tỉnh/thành phố',
      },
    ],
  });
  const warningRow = makeRow({
    id: '33333333-3333-4333-8333-333333333403',
    import_id: impBlocked.id,
    row_number: 7,
    status: 'WARNING',
    scope_identifier: 'BR-WARN-07',
    issues: [
      {
        field: 'contact_email',
        code: 'OPTIONAL_MISSING',
        severity: 'WARNING',
        message: 'Thiếu email liên hệ không bắt buộc',
      },
    ],
  });
  const validRow = makeRow({
    id: '33333333-3333-4333-8333-333333333404',
    import_id: impBlocked.id,
    row_number: 1,
    status: 'VALID',
    scope_identifier: 'BR-OK-01',
    issues: [],
  });

  let releaseSlowError: (() => void) | null = null;
  let errorFilterCalls = 0;

  await page.route(`${API_PREFIX}?*`, (route) => route.fulfill(listEnvelope([impBlocked], 1)));
  await page.route(`${API_PREFIX}/${impBlocked.id}`, (route) =>
    route.fulfill(detailEnvelope(impBlocked, [impBlocked]))
  );
  await page.route(`${API_PREFIX}/${impBlocked.id}/rows?*`, async (route) => {
    const url = new URL(route.request().url());
    const status = url.searchParams.get('status') ?? '';
    const pageNum = Number(url.searchParams.get('page') ?? '1');
    if (status === 'ERROR') {
      errorFilterCalls += 1;
      if (errorFilterCalls === 1) {
        await new Promise<void>((done) => {
          releaseSlowError = done;
        });
        return route.fulfill(rowsEnvelope([errorRowPage1], 60, 1, 50));
      }
      return route.fulfill(
        pageNum === 2
          ? rowsEnvelope([errorRowPage2], 60, 2, 50)
          : rowsEnvelope([errorRowPage1], 60, 1, 50)
      );
    }
    if (status === 'WARNING') {
      return route.fulfill(rowsEnvelope([warningRow], 1, 1, 50));
    }
    if (status === 'VALID') {
      return route.fulfill(rowsEnvelope([validRow], 1, 1, 50));
    }
    return route.fulfill(rowsEnvelope([validRow, errorRowPage1, warningRow], 3, 1, 50));
  });

  await mountScreen(page);
  await page.getByTestId(`open-import-${impBlocked.id}`).click();
  const rowsTable = page.getByTestId('import-rows-table');
  await expect(rowsTable).toContainText('BR-ERR-01');
  await expect(rowsTable).toContainText('DUPLICATE_BRANCH_CODE');
  await expect(rowsTable).toContainText('branch_code');
  await expect(rowsTable).toContainText('Chặn áp dụng');
  await expect(rowsTable).toContainText('Mã chi nhánh bị trùng trong tệp');

  // Raw / normalized data PII must never appear anywhere in DOM
  const bodyText = await page.locator('body').innerText();
  expect(bodyText).not.toContain(SECRET_RAW_PHONE);
  expect(bodyText).not.toContain(SECRET_RAW_ADDRESS);

  // Stale response test: click ERROR (held slow), immediately click WARNING (fast), then release slow ERROR
  await page.getByRole('tab', { name: 'Lỗi' }).click();
  await page.getByRole('tab', { name: 'Cảnh báo' }).click();
  await expect(rowsTable).toContainText('BR-WARN-07');
  await expect(rowsTable).not.toContainText('BR-ERR-01');
  releaseSlowError!();
  await page.waitForTimeout(120);
  await expect(rowsTable).toContainText('BR-WARN-07');
  await expect(rowsTable).not.toContainText('BR-ERR-01');

  // Filter by ERROR and page 1 -> 2 -> 1
  await page.getByRole('tab', { name: 'Lỗi' }).click();
  await expect(rowsTable).toContainText('BR-ERR-01');
  await page.getByTestId('import-rows-next').click();
  await expect(rowsTable).toContainText('BR-ERR-51');
  await expect(rowsTable).toContainText('Thiếu tỉnh/thành phố');
  await page.getByTestId('import-rows-prev').click();
  await expect(rowsTable).toContainText('BR-ERR-01');

  // Filter by VALID and All
  await page.getByRole('tab', { name: 'Hợp lệ' }).click();
  await expect(rowsTable).toContainText('BR-OK-01');
  await page.getByRole('tab', { name: 'Tất cả' }).click();
  await expect(rowsTable).toContainText('BR-WARN-07');
});

import { expect, test, type Page } from '@playwright/test';
import { makeRow, rowsEnvelope, stubDetail, stubRows } from './imports-detail-support';
import {
  allowStatuses,
  detailEnvelope,
  errorEnvelope,
  historyEnvelope,
  makeSummary,
  mountScreen,
  registerImportsHarness,
  stubHistory,
} from './imports-support';

// FEAT-COM-04 Slice B1c: import detail with manual refresh (AC-COM-04-10d) and row results
// with filter, paging and the stale-response guard (AC-COM-04-10e).
registerImportsHarness();

const ID = '11111111-1111-4111-8111-111111111111';
const HASH = 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0';
const staged = makeSummary({ id: ID });
const older = makeSummary({
  id: '11111111-1111-4111-8111-1111111110b1',
  file_name: 'chi-nhanh-cu.csv',
  status: 'BLOCKED',
  revision: 1,
});
const issue = (code: string, severity = 'BLOCKING', field = 'code') => ({
  field,
  code,
  message: `Dòng 4: thông báo kiểm tra ${code}`,
  severity,
});

async function openDetail(page: Page, token = 'test-token'): Promise<void> {
  await mountScreen(page, token);
  await page.getByTestId('import-history-open').first().click();
  await expect(page.getByTestId('import-detail')).toBeVisible();
}

test('downloads the selected revision issue CSV with the session, and rejects JSON', async ({
  page,
}) => {
  const blocked = makeSummary({ status: 'BLOCKED', valid_rows: 7, error_rows: 3 });
  await stubHistory(page, () => ({ status: 200, json: historyEnvelope([blocked]) }));
  await stubDetail(page, ID, () => detailEnvelope(blocked));
  await stubRows(page, ID, () => ({ status: 200, json: rowsEnvelope([]) }));
  const requests: string[] = [];
  await page.route('**/api/v1/imports/' + ID + '/issues/export', async (route) => {
    requests.push(route.request().headers().authorization ?? '');
    if (requests.length === 1) {
      await route.fulfill({ status: 200, json: { data: 'unexpected response' } });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'text/csv; charset=utf-8',
      body: 'Dòng,Mã lỗi\n4,INVALID_CODE\n',
    });
  });
  await openDetail(page, 'issues-token');
  await page.getByRole('button', { name: 'Tải CSV lỗi và cảnh báo' }).click();
  const error = page.getByTestId('import-issues-error');
  await expect(error).toContainText('dữ liệu không hợp lệ');
  await expect(page.getByText('Đã gửi tệp CSV xuống trình duyệt.')).toHaveCount(0);
  const downloading = page.waitForEvent('download');
  await error.getByRole('button', { name: 'Thử lại' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('issues_' + ID + '.csv');
  expect(requests).toEqual(['Bearer issues-token', 'Bearer issues-token']);
  await expect(page.getByText('Đã gửi tệp CSV xuống trình duyệt.')).toBeVisible();
});

test('AC-COM-04-10d: a VALIDATING import refreshed by hand shows BLOCKED with its rows', async ({
  page,
}) => {
  const validating = makeSummary({ status: 'VALIDATING', total_rows: 0, valid_rows: 0 });
  const blocked = makeSummary({ status: 'BLOCKED', valid_rows: 7, error_rows: 3 });
  await stubHistory(page, () => ({ status: 200, json: historyEnvelope([validating]) }));
  const tokens = await stubDetail(page, ID, (call) =>
    detailEnvelope(call === 1 ? validating : blocked)
  );
  let ready = false;
  await stubRows(page, ID, () => ({
    status: 200,
    json: rowsEnvelope(ready ? [makeRow(4, 'ERROR', [issue('INVALID_SCOPE_IDENTIFIER')])] : []),
  }));
  await openDetail(page, 'detail-token');
  await expect(page.getByTestId('import-detail-status')).toHaveText('Đang kiểm tra');
  await expect(page.getByTestId('import-detail-note')).toContainText('Làm mới');
  await expect(page.getByTestId('import-rows-empty')).toBeVisible();

  ready = true;
  await page.getByTestId('import-detail-refresh').click();
  await expect(page.getByTestId('import-detail-status')).toHaveText('Bị chặn do lỗi');
  await expect(page.getByTestId('import-detail-note')).toContainText('Có 3 dòng lỗi chặn');
  await expect(page.getByTestId('import-detail-counts')).toContainText('7');
  await expect(page.getByTestId('import-row')).toHaveCount(1);
  expect(tokens).toEqual(['Bearer detail-token', 'Bearer detail-token']);
  await expect(page.getByRole('button', { name: /áp dụng/i })).toHaveCount(0);
});

test('AC-COM-04-10d: a STAGED import shows counts, the full hash and its revisions', async ({
  page,
}) => {
  await stubHistory(page, () => ({ status: 200, json: historyEnvelope([staged]) }));
  await stubDetail(page, ID, () => detailEnvelope(staged, [staged, older]));
  await stubRows(page, ID, () => ({ status: 200, json: rowsEnvelope([makeRow(1, 'VALID')]) }));
  await openDetail(page);
  await expect(page.getByTestId('import-detail-status')).toHaveText('Sẵn sàng áp dụng');
  await expect(page.getByTestId('import-detail-hash')).toHaveText(HASH);
  await expect(page.getByTestId('import-detail-note')).toContainText('Áp dụng phiên bản này');
  const revisions = page.getByTestId('import-revision');
  await expect(revisions).toHaveCount(2);
  await expect(revisions.nth(0)).toContainText('Phiên bản 2');
  await expect(revisions.nth(0)).toContainText('(đang xem)');
  await expect(revisions.nth(1)).toContainText('chi-nhanh-cu.csv');
  await expect(revisions.nth(1)).toContainText('Bị chặn do lỗi');
  await expect(page.getByTestId('import-promote-open')).toBeVisible();
  await page.getByRole('button', { name: 'Đóng' }).click();
  await expect(page.getByTestId('import-detail')).toHaveCount(0);
});

test('AC-COM-04-10d: a 404 detail shows safe text, the correlation id and a retry', async ({
  page,
}) => {
  allowStatuses(page, 404);
  await stubHistory(page, () => ({ status: 200, json: historyEnvelope([staged]) }));
  await stubDetail(page, ID, (call) =>
    call === 1 ? errorEnvelope(404, 'IMPORT_NOT_FOUND', 'corr-404') : detailEnvelope(staged)
  );
  await stubRows(page, ID, () => ({ status: 200, json: rowsEnvelope([]) }));
  await openDetail(page);
  const error = page.getByTestId('import-detail-error');
  await expect(error).toContainText('Không tìm thấy lượt nhập này');
  await expect(error).toContainText('corr-404');
  await expect(error).not.toContainText('BACKEND_DIAGNOSTIC_SECRET_TEXT');
  await error.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('import-detail-status')).toHaveText('Sẵn sàng áp dụng');
});

test('AC-COM-04-10e: ERROR filter and paging show issues and never raw data', async ({ page }) => {
  await stubHistory(page, () => ({ status: 200, json: historyEnvelope([staged]) }));
  await stubDetail(page, ID, () => detailEnvelope(staged));
  const queries = await stubRows(page, ID, (q) => {
    if (q.get('status') !== 'ERROR')
      return { status: 200, json: rowsEnvelope([makeRow(1, 'VALID')]) };
    const n = q.get('page') === '2' ? 60 : 4;
    return { status: 200, json: rowsEnvelope([makeRow(n, 'ERROR', [issue(`CODE_P${n}`)])], 120) };
  });
  await openDetail(page);
  await expect(page.getByTestId('import-row')).toHaveCount(1);
  await page.getByTestId('import-rows-filter').selectOption('ERROR');
  await expect(page.getByTestId('import-row-issue')).toContainText('CODE_P4');
  await expect(page.getByTestId('import-rows-page')).toHaveText('Trang 1 / 3');
  const shown = page.getByTestId('import-row-issue');
  await expect(shown).toContainText('Chặn');
  await expect(shown).toContainText('code');
  await expect(shown).toContainText('Dòng 4: thông báo kiểm tra CODE_P4');
  await page.getByRole('button', { name: 'Trang sau' }).click();
  await expect(page.getByTestId('import-row-issue')).toContainText('CODE_P60');
  await expect(page.getByTestId('import-rows-page')).toHaveText('Trang 2 / 3');
  expect(queries).toEqual([
    'page=1&limit=50',
    'status=ERROR&page=1&limit=50',
    'status=ERROR&page=2&limit=50',
  ]);
  await expect(page.locator('body')).not.toContainText('RAW_CELL_MARKER');
});

test('AC-COM-04-10e: a slow earlier answer arriving after a faster one is dropped', async ({
  page,
}) => {
  await stubHistory(page, () => ({ status: 200, json: historyEnvelope([staged]) }));
  await stubDetail(page, ID, () => detailEnvelope(staged));
  await stubRows(page, ID, async (q) => {
    const status = q.get('status');
    if (status === 'ERROR') {
      await new Promise((resolve) => setTimeout(resolve, 800));
      return { status: 200, json: rowsEnvelope([makeRow(4, 'ERROR', [issue('SLOW_STALE')])]) };
    }
    if (status === 'WARNING') {
      const warn = issue('DATA_INCOMPLETE', 'WARNING', 'phone');
      return { status: 200, json: rowsEnvelope([makeRow(9, 'WARNING', [warn])]) };
    }
    return { status: 200, json: rowsEnvelope([makeRow(1, 'VALID')]) };
  });
  await openDetail(page);
  await expect(page.getByTestId('import-row')).toHaveCount(1);
  const slow = page.waitForResponse((res) => res.url().includes('status=ERROR'));
  await page.getByTestId('import-rows-filter').selectOption('ERROR');
  await page.getByTestId('import-rows-filter').selectOption('WARNING');
  await expect(page.getByTestId('import-row-issue')).toContainText('DATA_INCOMPLETE');
  await slow;
  // Let the stale answer's body be read and settle before checking it was dropped.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 200)));
  await expect(page.getByTestId('import-row')).toHaveCount(1);
  await expect(page.getByTestId('import-row')).toContainText('Cảnh báo');
  await expect(page.locator('body')).not.toContainText('SLOW_STALE');
});

test('AC-COM-04-10e: a 403 from the rows read locks the screen', async ({ page }) => {
  allowStatuses(page, 403);
  await stubHistory(page, () => ({ status: 200, json: historyEnvelope([staged]) }));
  await stubDetail(page, ID, () => detailEnvelope(staged));
  await stubRows(page, ID, () => errorEnvelope(403, 'FORBIDDEN', 'corr-rows-403'));
  await mountScreen(page);
  await page.getByTestId('import-history-open').click();
  await expect(page.getByTestId('imports-forbidden')).toContainText('corr-rows-403');
  await expect(page.getByTestId('import-detail')).toHaveCount(0);
  await expect(page.getByLabel('Chọn tệp CSV chi nhánh')).toBeDisabled();
});

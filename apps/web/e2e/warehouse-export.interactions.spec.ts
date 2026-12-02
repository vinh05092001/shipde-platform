import AxeBuilder from '@axe-core/playwright';
import { readFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import {
  JOB_ID,
  KEY,
  created,
  csv,
  failure,
  job,
  openHarness,
  type Harness,
} from './warehouse-export-fixtures';

// FEAT-COM-05 Slice B1 (AC-COM-05-14): every state of the warehouse export dialog against
// stubbed /api/v1/exports answers. Fails on page or console errors, foreign requests and any
// HTTP error status the test did not declare.
let h: Harness;
test.beforeEach(async ({ page }) => {
  h = await openHarness(page);
});
test.afterEach(() => {
  expect(h.problems).toEqual([]);
});

const exportButton = (page: Page) => page.getByRole('button', { name: 'Xuất CSV' });
const status = (page: Page) => page.getByLabel('Trạng thái kho');
const clamp = (page: Page) =>
  page.getByLabel('Nếu vượt giới hạn xuất, chỉ xuất phần đầu danh sách');
const posts = () => h.seen.filter((s) => s.method === 'POST');

test('idle dialog exports all warehouses and downloads the CSV with the session', async ({
  page,
}) => {
  await expect(page.getByTestId('warehouse-export-outcome')).toBeEmpty();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  h.replies.push(created(job()), csv());
  await exportButton(page).click();
  const success = page.getByTestId('export-success');
  await expect(success).toContainText('Đã xuất 3 kho vào tệp CSV.');
  await expect(success).toContainText(JOB_ID);
  await expect(success).toContainText('export-rules-v1');
  expect(posts()).toEqual([
    {
      method: 'POST',
      path: '/api/v1/exports',
      key: expect.stringMatching(KEY),
      auth: 'Bearer session-token-1',
      body: { resource: 'warehouses', format: 'csv', sync: true },
    },
  ]);
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Tải tệp CSV' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('shipde_warehouses_7f0c2a1e.csv');
  expect(await readFile((await download.path()) as string, 'utf8')).toContain('HCM-01');
  expect(h.seen.at(-1)).toMatchObject({
    method: 'GET',
    path: `/api/v1/exports/${JOB_ID}/download`,
    auth: 'Bearer session-token-1',
  });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('status filter and clamp travel as filters; out-of-scope rows show as partial', async ({
  page,
}) => {
  await status(page).selectOption('inactive');
  await clamp(page).check();
  h.replies.push(
    created(job({ exported: 2, skipped: 4, metadata: { truncation_note: 'x' } as never }))
  );
  await exportButton(page).click();
  const partial = page.getByTestId('export-partial');
  await expect(partial).toContainText('Đã xuất 2 kho vào tệp CSV.');
  await expect(partial).toContainText('4 kho ngoài phạm vi kho của bạn không có trong tệp.');
  await expect(partial).toContainText('tệp chỉ gồm phần đầu danh sách');
  await expect(page.getByRole('button', { name: 'Tải tệp CSV' })).toBeEnabled();
  expect(posts()[0].body).toEqual({
    resource: 'warehouses',
    format: 'csv',
    sync: true,
    filters: { status: 'inactive', clamp: true },
  });
});

test('no matching warehouse is an empty state without a download', async ({ page }) => {
  h.replies.push(created(job({ exported: 0 })));
  await exportButton(page).click();
  await expect(page.getByTestId('export-empty')).toContainText('Không có kho nào khớp bộ lọc');
  await expect(page.getByRole('button', { name: 'Tải tệp CSV' })).toHaveCount(0);
});

test('loading locks the form and Enter sends nothing more', async ({ page }) => {
  h.replies.push({ ...created(job()), delayMs: 600 });
  await exportButton(page).click();
  await expect(page.getByRole('status')).toHaveText('Đang tạo tệp xuất…');
  await expect(page.getByRole('button', { name: 'Đang xuất…' })).toBeDisabled();
  await expect(status(page)).toBeDisabled();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('export-success')).toBeVisible();
  expect(posts()).toHaveLength(1);
});

test('row limit is a validation state; choosing clamp sends a new command', async ({ page }) => {
  h.allowed.push(400);
  h.replies.push(failure(400, 'EXPORT_LIMIT_EXCEEDED'), created(job()));
  await exportButton(page).click();
  await expect(page.getByTestId('export-validation')).toContainText('vượt giới hạn');
  await expect(page.getByTestId('export-validation')).not.toContainText('backend diagnostic');
  await expect(clamp(page)).toHaveAttribute('aria-invalid', 'true');
  await clamp(page).check();
  await exportButton(page).click();
  await expect(page.getByTestId('export-success')).toBeVisible();
  const [first, second] = posts();
  expect(second.body).toMatchObject({ filters: { clamp: true } });
  expect(second.key).not.toBe(first.key);
});

test('a 503 retry replays the frozen command with the same key', async ({ page }) => {
  h.allowed.push(503);
  h.replies.push(failure(503, 'SERVICE_UNAVAILABLE'), created(job()));
  await exportButton(page).click();
  const error = page.getByTestId('export-error');
  await expect(error).toContainText('danh sách kho không bị thay đổi');
  await expect(error).toContainText('corr-503');
  await status(page).selectOption('active');
  await error.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('export-success')).toBeVisible();
  const [first, retry] = posts();
  expect(retry.key).toBe(first.key);
  expect(retry.body).toEqual(first.body);
});

test('403 is a dedicated forbidden state that locks the dialog', async ({ page }) => {
  h.allowed.push(403);
  h.replies.push(failure(403, 'FORBIDDEN'));
  await exportButton(page).click();
  await expect(page.getByTestId('export-forbidden')).toContainText('iam:shop_config');
  await expect(exportButton(page)).toBeDisabled();
  await expect(status(page)).toBeDisabled();
  await page.keyboard.press('Enter');
  expect(posts()).toHaveLength(1);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('expired session asks to log in again without a retry', async ({ page }) => {
  h.allowed.push(401);
  h.replies.push(failure(401, 'SESSION_INVALID', { next_action: 'LOGIN' }));
  await exportButton(page).click();
  await expect(page.getByTestId('export-session')).toContainText('Đăng nhập lại');
  await expect(page.getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
});

test('a pending replay is checked again by id; a failed job names its code', async ({ page }) => {
  h.replies.push(
    created(job({ status: 'processing', exported: 0 })),
    created(job({ status: 'failed', exported: 0, error_code: 'PROCESSING_TIMEOUT' }), 200)
  );
  await exportButton(page).click();
  await expect(page.getByTestId('export-pending')).toContainText('Tệp đang được tạo');
  await page.getByRole('button', { name: 'Kiểm tra lại' }).click();
  await expect(page.getByTestId('export-failed')).toContainText('PROCESSING_TIMEOUT');
  expect(h.seen.at(-1)).toMatchObject({ method: 'GET', path: `/api/v1/exports/${JOB_ID}` });
});

test('download refused for narrowed scope explains it; a plain 403 locks', async ({ page }) => {
  h.allowed.push(403);
  h.replies.push(created(job()), failure(403, 'SCOPE_FORBIDDEN'), failure(403, 'FORBIDDEN'));
  await exportButton(page).click();
  const download = page.getByRole('button', { name: 'Tải tệp CSV' });
  await download.click();
  await expect(page.getByTestId('export-download-problem')).toContainText(
    'Phạm vi kho của bạn đã thay đổi'
  );
  await expect(download).toBeEnabled();
  await download.click();
  await expect(page.getByTestId('export-forbidden')).toBeVisible();
  await expect(download).toBeDisabled();
  await expect(exportButton(page)).toBeDisabled();
});

test('expired file asks for a new export', async ({ page }) => {
  h.allowed.push(410);
  h.replies.push(created(job()), failure(410, 'EXPORT_EXPIRED'));
  await exportButton(page).click();
  await page.getByRole('button', { name: 'Tải tệp CSV' }).click();
  await expect(page.getByTestId('export-download-problem')).toContainText('hết hạn lưu trữ');
});

test('close button and Escape both close the dialog', async ({ page }) => {
  const closed = () =>
    page.evaluate(() => (window as unknown as { closeCount: number }).closeCount);
  await page.getByRole('button', { name: 'Đóng hộp thoại xuất' }).click();
  expect(await closed()).toBe(1);
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  expect(await closed()).toBe(2);
  await page.keyboard.press('Escape');
  expect(await closed()).toBe(3);
  expect(h.seen).toEqual([]);
});

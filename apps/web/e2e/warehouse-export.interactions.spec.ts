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
  launcher,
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

test('FEAT-ADM-06: a DATA_EXPORT switched off by Ship Dễ shows its own state, not the role text', async ({
  page,
}) => {
  h.allowed.push(403);
  h.replies.push(failure(403, 'CAPABILITY_DISABLED', { capability: 'DATA_EXPORT' }));
  await exportButton(page).click();
  await expect(page.getByTestId('state-capability-off')).toContainText('Ship Dễ đã tắt tính năng');
  await expect(page.getByTestId('export-forbidden')).toHaveCount(0);
  await expect(page.getByText('iam:shop_config')).toHaveCount(0);
  await expect(exportButton(page)).toBeDisabled();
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

test('D-B1-6: the launcher follows the role from /me + /roles, not the stored login user', async ({
  browser,
  page,
}) => {
  // beforeEach opened the dialog for an OWNER whose stored login user has no permissions.
  // The open modal hides the page from assistive tech; close it to find the launcher again.
  await page.keyboard.press('Escape');
  await expect(launcher(page)).toBeVisible();
  const other = await browser.newPage();
  const g = await openHarness(other, 'FINANCE', false);
  await other.waitForLoadState('networkidle');
  await expect(launcher(other)).toHaveCount(0);
  expect(g.problems).toEqual([]);
  await other.close();
});

test('a failed status check keeps the job; the check and Xuất CSV reuse it', async ({ page }) => {
  h.allowed.push(503);
  h.replies.push(
    created(job({ status: 'processing', exported: 0 })),
    failure(503, 'SERVICE_UNAVAILABLE'),
    created(job({ status: 'processing', exported: 0 }), 200),
    created(job(), 200)
  );
  await exportButton(page).click();
  const check = page.getByRole('button', { name: 'Kiểm tra lại' });
  await check.click();
  await expect(page.getByTestId('export-check-problem')).toContainText('vẫn được giữ');
  await expect(page.getByTestId('export-pending')).toBeVisible();
  await exportButton(page).click();
  await expect(page.getByTestId('export-pending')).toBeVisible();
  await check.click();
  await expect(page.getByTestId('export-success')).toBeVisible();
  const [first, again] = posts();
  expect(again.key).toBe(first.key);
  expect(h.seen.map((s) => s.method)).toEqual(['POST', 'GET', 'POST', 'GET']);
  expect(h.seen.filter((s) => s.method === 'GET').map((s) => s.path)).toEqual([
    `/api/v1/exports/${JOB_ID}`,
    `/api/v1/exports/${JOB_ID}`,
  ]);
});

test('D-B1-2: closing the dialog aborts a running status check', async ({ page }) => {
  h.replies.push(created(job({ status: 'processing', exported: 0 })), {
    ...created(job(), 200),
    delayMs: 800,
  });
  await exportButton(page).click();
  await page.getByRole('button', { name: 'Kiểm tra lại' }).click();
  await expect(page.getByRole('button', { name: 'Đang kiểm tra…' })).toBeVisible();
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => h.aborted).toEqual([`/api/v1/exports/${JOB_ID}`]);
});

test('D-B1-4: a late download 403 still locks; export waits for the download', async ({ page }) => {
  h.allowed.push(403);
  h.replies.push(created(job()), { ...failure(403, 'FORBIDDEN'), delayMs: 800 });
  await exportButton(page).click();
  await page.getByRole('button', { name: 'Tải tệp CSV' }).click();
  await expect(page.getByRole('button', { name: 'Đang tải tệp…' })).toBeVisible();
  // Checked at once, before the delayed 403 arrives and locks the dialog anyway.
  expect(await exportButton(page).isDisabled()).toBe(true);
  expect(await status(page).isDisabled()).toBe(true);
  // A submit while downloading (e.g. Enter) must not replace the result and drop the 403.
  h.replies.push(created(job()));
  await page.locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit());
  await expect(page.getByTestId('export-forbidden')).toBeVisible();
  await expect(exportButton(page)).toBeDisabled();
  expect(posts()).toHaveLength(1);
});

test('focus stays in the dialog and returns to the launcher on Đóng and Escape', async ({
  page,
}) => {
  const dialog = page.getByRole('dialog', { name: 'Xuất danh sách kho (CSV)' });
  const inside = () => dialog.evaluate((d) => d.contains(document.activeElement));
  for (let i = 0; i < 6; i += 1) {
    await page.keyboard.press('Tab');
    expect(await inside()).toBe(true);
  }
  await page.keyboard.press('Shift+Tab');
  expect(await inside()).toBe(true);
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(launcher(page)).toBeFocused();
  await launcher(page).click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(launcher(page)).toBeFocused();
  expect(h.seen).toEqual([]);
});

import AxeBuilder from '@axe-core/playwright';
import { readFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import {
  JOB_ID,
  KEY,
  created,
  failure,
  launcher,
  maskedUsersCsv,
  openHarness,
  syntheticUsers,
  userJob,
  type Harness,
} from './user-export-fixtures';

// FEAT-COM-05 Slice B2a (AC-COM-05-14): every state of the user CSV export dialog on
// `/settings/users` against stubbed `/api/v1/exports` answers. Fails on page or console errors,
// foreign requests and any HTTP error status the test did not declare.
let h: Harness;
test.beforeEach(async ({ page }) => {
  h = await openHarness(page);
});
test.afterEach(() => {
  expect(h.problems).toEqual([]);
});

const exportButton = (page: Page) =>
  page.getByTestId('user-export-dialog').getByRole('button', { name: 'Xuất CSV', exact: true });
const roleSelect = (page: Page) => page.getByLabel('Vai trò người dùng');
const statusSelect = (page: Page) => page.getByLabel('Trạng thái tài khoản');
const clampBox = (page: Page) =>
  page.getByLabel('Nếu vượt giới hạn xuất, chỉ xuất phần đầu danh sách');
const posts = () => h.seen.filter((s) => s.method === 'POST');

test('idle dialog exports users and downloads masked CSV while preserving /settings/users state', async ({
  page,
}) => {
  const listCallsBefore = h.userListCalls;
  await expect(page.getByTestId('user-export-outcome')).toBeEmpty();
  expect(
    (await new AxeBuilder({ page }).include('[data-testid="user-export-dialog"]').analyze())
      .violations
  ).toEqual([]);

  h.replies.push(created(userJob()), maskedUsersCsv());
  await exportButton(page).click();

  const success = page.getByTestId('export-success');
  await expect(success).toContainText('Đã xuất 3 người dùng vào tệp CSV.');
  await expect(success).toContainText(JOB_ID);
  await expect(success).toContainText('export-rules-v1');
  expect(posts()).toEqual([
    {
      method: 'POST',
      path: '/api/v1/exports',
      key: expect.stringMatching(KEY),
      auth: expect.stringMatching(/^Bearer /),
      body: { resource: 'users', format: 'csv', sync: true },
    },
  ]);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Tải tệp CSV' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('shipde_users_9c4d1b2a.csv');
  const downloadedText = await readFile((await download.path()) as string, 'utf8');
  expect(downloadedText).toContain('u***1@example.test');
  expect(downloadedText).toContain('090****001');
  expect(h.seen.at(-1)).toMatchObject({
    method: 'GET',
    path: `/api/v1/exports/${JOB_ID}/download`,
    auth: expect.stringMatching(/^Bearer /),
  });
  expect(
    (await new AxeBuilder({ page }).include('[data-testid="user-export-dialog"]').analyze())
      .violations
  ).toEqual([]);

  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await expect(page.getByTestId(`user-row-${syntheticUsers[0].id}`)).toBeVisible();
  expect(h.userListCalls).toBe(listCallsBefore);
});

test('role, lowercase status and clamp travel as filters; truncated and failed rows show as partial', async ({
  page,
}) => {
  await roleSelect(page).selectOption('OPS_CSKH');
  await statusSelect(page).selectOption('suspended');
  await clampBox(page).check();
  h.replies.push(
    created(userJob({ exported: 2, failed: 1, metadata: { truncation_note: 'clamped' } as never }))
  );
  await exportButton(page).click();

  const partial = page.getByTestId('export-partial');
  await expect(partial).toContainText('Đã xuất 2 người dùng vào tệp CSV.');
  await expect(partial).toContainText('1 người dùng không xuất được.');
  await expect(partial).toContainText('tệp chỉ gồm phần đầu danh sách');
  await expect(page.getByRole('button', { name: 'Tải tệp CSV' })).toBeEnabled();
  expect(posts()[0].body).toEqual({
    resource: 'users',
    format: 'csv',
    sync: true,
    filters: { role: 'OPS_CSKH', status: 'suspended', clamp: true },
  });
});

test('clamped truncation without failed rows still renders partial state', async ({ page }) => {
  await clampBox(page).check();
  h.replies.push(
    created(userJob({ exported: 5, failed: 0, metadata: { truncation_note: 'clamped' } as never }))
  );
  await exportButton(page).click();

  const partial = page.getByTestId('export-partial');
  await expect(partial).toContainText('Đã xuất 5 người dùng vào tệp CSV.');
  await expect(partial).toContainText('tệp chỉ gồm phần đầu danh sách');
  await expect(page.getByRole('button', { name: 'Tải tệp CSV' })).toBeEnabled();
});

test('no matching user is an empty state without a download', async ({ page }) => {
  h.replies.push(created(userJob({ exported: 0 })));
  await exportButton(page).click();
  await expect(page.getByTestId('export-empty')).toContainText(
    'Không có người dùng nào khớp bộ lọc'
  );
  await expect(page.getByRole('button', { name: 'Tải tệp CSV' })).toHaveCount(0);
});

test('loading locks the form and Enter sends nothing more', async ({ page }) => {
  h.replies.push({ ...created(userJob()), delayMs: 600 });
  await exportButton(page).click();
  await expect(page.getByRole('status').filter({ hasText: 'Đang tạo tệp xuất…' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Đang xuất…' })).toBeDisabled();
  await expect(roleSelect(page)).toBeDisabled();
  await expect(statusSelect(page)).toBeDisabled();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('export-success')).toBeVisible();
  expect(posts()).toHaveLength(1);
});

test('row limit and invalid filter fields show validation state; choosing clamp sends a new key', async ({
  page,
}) => {
  h.allowed.push(400);
  h.replies.push(
    failure(400, 'VALIDATION_ERROR', {
      fields: [{ field: 'filters.role', code: 'INVALID_VALUE' }],
    }),
    failure(400, 'EXPORT_LIMIT_EXCEEDED'),
    created(userJob())
  );

  await exportButton(page).click();
  await expect(page.getByTestId('export-validation')).toContainText('Yêu cầu xuất chưa hợp lệ');
  await expect(page.getByTestId('export-validation')).not.toContainText('backend diagnostic');
  await expect(roleSelect(page)).toHaveAttribute('aria-invalid', 'true');

  await exportButton(page).click();
  await expect(page.getByTestId('export-validation')).toContainText('vượt giới hạn');
  await expect(clampBox(page)).toHaveAttribute('aria-invalid', 'true');

  await clampBox(page).check();
  await exportButton(page).click();
  await expect(page.getByTestId('export-success')).toBeVisible();
  const [, second, third] = posts();
  expect(third.body).toMatchObject({ filters: { clamp: true } });
  expect(third.key).not.toBe(second.key);
});

test('a 503 retry replays the frozen command with the same key', async ({ page }) => {
  h.allowed.push(503);
  h.replies.push(failure(503, 'SERVICE_UNAVAILABLE'), created(userJob()));
  await exportButton(page).click();

  const error = page.getByTestId('export-error');
  await expect(error).toContainText('danh sách người dùng không bị thay đổi');
  await expect(error).toContainText('corr-503');
  await roleSelect(page).selectOption('ACCOUNTANT');
  await statusSelect(page).selectOption('active');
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

  await expect(page.getByTestId('export-forbidden')).toContainText('iam:manage_users');
  await expect(exportButton(page)).toBeDisabled();
  await expect(roleSelect(page)).toBeDisabled();
  await expect(statusSelect(page)).toBeDisabled();
  await page.keyboard.press('Enter');
  expect(posts()).toHaveLength(1);
  expect(
    (await new AxeBuilder({ page }).include('[data-testid="user-export-dialog"]').analyze())
      .violations
  ).toEqual([]);
});

test('expired session asks to log in again without a retry', async ({ page }) => {
  h.allowed.push(401);
  h.replies.push(failure(401, 'SESSION_INVALID', { next_action: 'LOGIN' }));
  await exportButton(page).click();
  await expect(page.getByTestId('export-session')).toContainText('Đăng nhập lại');
  await expect(
    page.getByTestId('user-export-dialog').getByRole('button', { name: 'Thử lại' })
  ).toHaveCount(0);
});

test('pending replay is checked by id; failed job names its code and failed check keeps job', async ({
  page,
}) => {
  h.allowed.push(503);
  h.replies.push(
    created(userJob({ status: 'processing', exported: 0 })),
    failure(503, 'SERVICE_UNAVAILABLE'),
    created(userJob({ status: 'failed', exported: 0, error_code: 'PROCESSING_TIMEOUT' }), 200)
  );
  await exportButton(page).click();
  await expect(page.getByTestId('export-pending')).toContainText('Tệp đang được tạo');
  const check = page.getByRole('button', { name: 'Kiểm tra lại' });
  await check.click();
  await expect(page.getByTestId('export-check-problem')).toContainText('vẫn được giữ');
  await check.click();
  await expect(page.getByTestId('export-failed')).toContainText('PROCESSING_TIMEOUT');
  expect(h.seen.at(-1)).toMatchObject({ method: 'GET', path: `/api/v1/exports/${JOB_ID}` });
});

test('closing the dialog aborts a running status check', async ({ page }) => {
  h.replies.push(created(userJob({ status: 'processing', exported: 0 })), {
    ...created(userJob(), 200),
    delayMs: 3000,
  });
  await exportButton(page).click();
  await page.getByRole('button', { name: 'Kiểm tra lại' }).click();
  await expect(page.getByRole('button', { name: 'Đang kiểm tra…' })).toBeVisible();
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => h.aborted).toEqual([`/api/v1/exports/${JOB_ID}`]);
});

test('download 403 locks the dialog while blocking mid-download export; 410 asks for new export', async ({
  page,
}) => {
  h.allowed.push(403, 410);
  h.replies.push(created(userJob()), failure(410, 'EXPORT_EXPIRED'), {
    ...failure(403, 'FORBIDDEN'),
    delayMs: 500,
  });
  await exportButton(page).click();
  const download = page.getByRole('button', { name: 'Tải tệp CSV' });
  await download.click();
  await expect(page.getByTestId('export-download-problem')).toContainText('hết hạn lưu trữ');

  await download.click();
  await expect(page.getByRole('button', { name: 'Đang tải tệp…' })).toBeVisible();
  expect(await exportButton(page).isDisabled()).toBe(true);
  expect(await roleSelect(page).isDisabled()).toBe(true);
  await page
    .getByTestId('user-export-dialog')
    .locator('form')
    .evaluate((form: HTMLFormElement) => form.requestSubmit());
  await expect(page.getByTestId('export-forbidden')).toContainText('iam:manage_users');
  await expect(download).toBeDisabled();
  await expect(exportButton(page)).toBeDisabled();
  expect(posts()).toHaveLength(1);
});

test('launcher follows live iam:manage_users from /me + /roles, not stored login user', async ({
  browser,
  page,
}) => {
  // The open modal hides the page from assistive tech; close it to find the launcher again.
  await page.keyboard.press('Escape');
  await expect(launcher(page)).toBeVisible();
  const other = await browser.newPage();
  const g = await openHarness(other, 'WAREHOUSE', false);
  await other.waitForLoadState('networkidle');
  await expect(launcher(other)).toHaveCount(0);
  expect(g.problems).toEqual([]);
  await other.close();
});

test('focus stays in dialog and returns to launcher on Đóng and Escape while keeping page input', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await page.getByTestId('user-search-input').fill('Nhân viên Mẫu');
  await launcher(page).click();

  const dialog = page.getByRole('dialog', { name: 'Xuất danh sách người dùng (CSV)' });
  const inside = () => dialog.evaluate((d) => d.contains(document.activeElement));
  for (let i = 0; i < 7; i += 1) {
    await page.keyboard.press('Tab');
    expect(await inside()).toBe(true);
  }
  await page.keyboard.press('Shift+Tab');
  expect(await inside()).toBe(true);

  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(launcher(page)).toBeFocused();
  await expect(page.getByTestId('user-search-input')).toHaveValue('Nhân viên Mẫu');

  await launcher(page).click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(launcher(page)).toBeFocused();
  expect(h.seen).toEqual([]);
});

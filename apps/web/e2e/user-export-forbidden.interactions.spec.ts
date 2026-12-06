import { test, expect, type Page } from '@playwright/test';
import {
  JOB_ID,
  created,
  failure,
  openHarness,
  stallNextResponse,
  userJob,
  type Harness,
} from './user-export-fixtures';

// FEAT-COM-05 Slice B2a: status-line 403 locks the user export dialog before any body is read,
// and a running status check locks the form and Enter just like a download does.
let h: Harness;
test.beforeEach(async ({ page }) => {
  h = await openHarness(page);
});
test.afterEach(() => {
  expect(h.problems).toEqual([]);
});

const exportButton = (page: Page) =>
  page.getByTestId('user-export-dialog').getByRole('button', { name: 'Xuất CSV', exact: true });
const posts = () => h.seen.filter((s) => s.method === 'POST');
const submitForm = (page: Page) =>
  page
    .getByTestId('user-export-dialog')
    .locator('form')
    .evaluate((form: HTMLFormElement) => form.requestSubmit());

test('a status-check 403 locks before its body loads; a new export cannot drop it', async ({
  page,
}) => {
  h.allowed.push(503);
  h.replies.push(created(userJob({ status: 'processing', exported: 0 })));
  await exportButton(page).click();
  await expect(page.getByTestId('export-pending')).toBeVisible();
  const stalled = await stallNextResponse(page, 'GET', `/api/v1/exports/${JOB_ID}`, 403);
  await page.getByRole('button', { name: 'Kiểm tra lại' }).click();
  await expect.poll(stalled).toBe(1);
  h.replies.push(failure(503, 'SERVICE_UNAVAILABLE'));
  await submitForm(page);
  await expect(page.getByTestId('export-forbidden')).toContainText('iam:manage_users');
  await expect(exportButton(page)).toBeDisabled();
  await expect(
    page.getByTestId('user-export-dialog').getByRole('button', { name: 'Thử lại' })
  ).toHaveCount(0);
  expect(posts()).toHaveLength(1);
});

test('a create 403 locks before its body loads', async ({ page }) => {
  const stalled = await stallNextResponse(page, 'POST', '/api/v1/exports', 403);
  await exportButton(page).click();
  await expect.poll(stalled).toBe(1);
  await expect(page.getByTestId('export-forbidden')).toContainText('iam:manage_users');
  await expect(exportButton(page)).toBeDisabled();
  await expect(page.getByLabel('Vai trò người dùng')).toBeDisabled();
  await expect(page.getByLabel('Trạng thái tài khoản')).toBeDisabled();
});

test('a running status check blocks Xuất CSV and Enter', async ({ page }) => {
  h.replies.push(created(userJob({ status: 'processing', exported: 0 })), {
    ...created(userJob(), 200),
    delayMs: 800,
  });
  await exportButton(page).click();
  await page.getByRole('button', { name: 'Kiểm tra lại' }).click();
  await expect(page.getByRole('button', { name: 'Đang kiểm tra…' })).toBeVisible();
  expect(await exportButton(page).isDisabled()).toBe(true);
  expect(await page.getByLabel('Vai trò người dùng').isDisabled()).toBe(true);
  await submitForm(page);
  await expect(page.getByTestId('export-success')).toBeVisible();
  await expect(exportButton(page)).toBeEnabled();
  expect(h.seen.map((s) => s.method)).toEqual(['POST', 'GET']);
});

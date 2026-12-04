import { test, expect, type Page } from '@playwright/test';
import {
  JOB_ID,
  created,
  failure,
  job,
  openHarness,
  stallNextResponse,
  type Harness,
} from './warehouse-export-fixtures';

// FEAT-COM-05 Slice B1, D-B1-2 (review round 2): a 403 locks the dialog as soon as its status
// line is known, before any body is read and whatever aborts the request later; a running status
// check blocks a new export like a download does.
let h: Harness;
test.beforeEach(async ({ page }) => {
  h = await openHarness(page);
});
test.afterEach(() => {
  expect(h.problems).toEqual([]);
});

const exportButton = (page: Page) => page.getByRole('button', { name: 'Xuất CSV' });
const posts = () => h.seen.filter((s) => s.method === 'POST');
const submitForm = (page: Page) =>
  page.locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit());

test('D-B1-2: a status-check 403 locks before its body loads; a new export cannot drop it', async ({
  page,
}) => {
  h.allowed.push(503);
  h.replies.push(created(job({ status: 'processing', exported: 0 })));
  await exportButton(page).click();
  await expect(page.getByTestId('export-pending')).toBeVisible();
  const stalled = await stallNextResponse(page, 'GET', `/api/v1/exports/${JOB_ID}`, 403);
  await page.getByRole('button', { name: 'Kiểm tra lại' }).click();
  await expect.poll(stalled).toBe(1);
  // The 403 headers are in, the body is not. A submission now (Enter, or a click while the button
  // still looked enabled) must neither abort the check into silence nor offer a retry.
  h.replies.push(failure(503, 'SERVICE_UNAVAILABLE'));
  await submitForm(page);
  await expect(page.getByTestId('export-forbidden')).toContainText('iam:shop_config');
  await expect(exportButton(page)).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Thử lại' })).toHaveCount(0);
  expect(posts()).toHaveLength(1);
});

test('D-B1-2: a create 403 locks before its body loads', async ({ page }) => {
  const stalled = await stallNextResponse(page, 'POST', '/api/v1/exports', 403);
  await exportButton(page).click();
  await expect.poll(stalled).toBe(1);
  await expect(page.getByTestId('export-forbidden')).toContainText('iam:shop_config');
  await expect(exportButton(page)).toBeDisabled();
  await expect(page.getByLabel('Trạng thái kho')).toBeDisabled();
});

test('D-B1-2: a running status check blocks Xuất CSV and Enter', async ({ page }) => {
  h.replies.push(created(job({ status: 'processing', exported: 0 })), {
    ...created(job(), 200),
    delayMs: 800,
  });
  await exportButton(page).click();
  await page.getByRole('button', { name: 'Kiểm tra lại' }).click();
  await expect(page.getByRole('button', { name: 'Đang kiểm tra…' })).toBeVisible();
  // Checked at once, before the delayed answer arrives.
  expect(await exportButton(page).isDisabled()).toBe(true);
  expect(await page.getByLabel('Trạng thái kho').isDisabled()).toBe(true);
  await submitForm(page);
  await expect(page.getByTestId('export-success')).toBeVisible();
  await expect(exportButton(page)).toBeEnabled();
  expect(h.seen.map((s) => s.method)).toEqual(['POST', 'GET']);
});

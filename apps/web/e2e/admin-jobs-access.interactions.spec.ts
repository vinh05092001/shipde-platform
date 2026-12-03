import { test, expect } from '@playwright/test';
import {
  SECRET,
  allow,
  counts,
  event,
  failure,
  list,
  registerJobsHarness,
  serve,
} from './admin-jobs-harness';

registerJobsHarness();

const storedToken = (page: import('@playwright/test').Page) =>
  page.evaluate(() => localStorage.getItem('shipde_token'));

test('AC-ADM-02-08: losing operator access clears the queue; recheck reads again', async ({
  page,
}) => {
  allow(page, 403);
  let denied = false;
  const seen = await serve(page, () => (denied ? failure(403, 'FORBIDDEN') : list([event(1)])));
  await expect(page.getByTestId(`outbox-row-${event(1).id}`)).toBeVisible();

  denied = true;
  await page.getByRole('button', { name: 'Tải lại' }).click();
  const forbidden = page.getByTestId('state-forbidden');
  await expect(forbidden).toContainText('Chỉ quản trị viên Ship Dễ');
  await expect(forbidden).toContainText('corr-403');
  await expect(page.getByTestId('outbox-table')).toHaveCount(0);
  await expect(page.getByTestId('count-FAILED')).toHaveCount(0);
  await expect(page.getByText(SECRET)).toHaveCount(0);

  denied = false;
  await page.getByRole('button', { name: 'Kiểm tra lại quyền' }).click();
  await expect(page.getByTestId(`outbox-row-${event(1).id}`)).toBeVisible();
  expect(seen).toHaveLength(3);
});

test('a 403 for a superseded request still locks the screen', async ({ page }) => {
  allow(page, 403);
  let release: () => void = () => {};
  const held = new Promise<void>((done) => (release = done));
  await serve(page, async (url) => {
    if (url.searchParams.get('status') === 'FAILED') {
      await held;
      return failure(403, 'FORBIDDEN');
    }
    return undefined; // PENDING stays unanswered
  });
  await page.getByTestId('status-PENDING').click();
  release();
  await expect(page.getByTestId('state-forbidden')).toBeVisible();
});

test('AC-ADM-02-08: an expired session signs out and offers sign-in', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'));
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  await expect(page.getByTestId('outbox-table')).toHaveCount(0);
  expect(await storedToken(page)).toBeNull();
  await page.route(`http://jobs.test/`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>login</title>' })
  );
  await page.getByRole('link', { name: 'Đăng nhập' }).click();
  await expect(page).toHaveTitle('login');
});

test('a 401 for a session another tab already replaced keeps the newer login', async ({ page }) => {
  allow(page, 401);
  let release: () => void = () => {};
  const held = new Promise<void>((done) => (release = done));
  await serve(page, async () => {
    await held;
    return failure(401, 'SESSION_INVALID');
  });
  await page.evaluate(() => localStorage.setItem('shipde_token', 'newer-token'));
  release();
  await page.waitForTimeout(300);
  expect(await storedToken(page)).toBe('newer-token');
  await expect(page.getByTestId('outbox-table')).toHaveCount(0);
});

test('503 shows a retry with the correlation ID and never the server text', async ({ page }) => {
  allow(page, 503);
  let down = true;
  await serve(page, () => (down ? failure(503, 'SERVICE_UNAVAILABLE') : list([event(1)])));
  const error = page.getByTestId('state-error');
  await expect(error).toContainText('Chưa tải được hàng đợi. Không có sự kiện nào bị thay đổi.');
  await expect(error).toContainText('corr-503');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  down = false;
  await error.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId(`outbox-row-${event(1).id}`)).toBeVisible();
});

test('off-contract answers are errors, never partial data', async ({ page }) => {
  const bad = [
    { ...list([event(1, { created_at: '2026-02-30T00:00:00Z' })]) },
    { ...list([event(1, { scheduled_at: '2026-12-02T03:05:60Z' })]) },
    { ...list([{ ...event(1), payload: { phone: '0901234567' } } as never]) },
    { ...list([event(1, { status: 'PENDING' })]) },
    list([event(1)], counts(5)),
  ];
  let n = 0;
  await serve(page, () => (n < bad.length ? bad[n++] : list([event(9)])));
  for (let i = 0; i < bad.length; i += 1) {
    await expect.poll(() => n).toBe(i + 1);
    await expect(page.getByTestId('state-error')).toBeVisible();
    await expect(page.getByTestId('outbox-table')).toHaveCount(0);
    await page.getByRole('button', { name: 'Thử lại' }).click();
  }
  await expect(page.getByTestId(`outbox-row-${event(9).id}`)).toBeVisible();
});

test('a refused query returns to the default list', async ({ page }) => {
  allow(page, 400);
  let refused = true;
  const seen = await serve(page, () => {
    if (refused) {
      refused = false;
      return failure(400, 'VALIDATION_ERROR');
    }
    return list([event(1)]);
  });
  await expect(page.getByTestId('state-validation')).toBeVisible();
  await page.getByRole('button', { name: 'Về danh sách mặc định' }).click();
  await expect(page.getByTestId(`outbox-row-${event(1).id}`)).toBeVisible();
  expect(seen.at(-1)!.searchParams.toString()).toBe('status=FAILED&page=1&page_size=50');
});

import { test, expect, type Page } from '@playwright/test';
import {
  LIVE,
  ORIGIN,
  SECRET,
  allow,
  failure,
  list,
  registerCatalogHarness,
  revision,
  serve,
} from './admin-catalog-harness';

registerCatalogHarness();

const row = (page: Page) => page.getByTestId(`revision-row-${LIVE}`);
const storedToken = (page: Page) => page.evaluate(() => localStorage.getItem('shipde_token'));

test('AC-ADM-01-10: losing operator access clears the list; recheck reads again', async ({
  page,
}) => {
  allow(page, 403);
  let denied = false;
  const seen = await serve(page, () =>
    denied ? failure(403, 'FORBIDDEN') : list([revision(LIVE, { carriers: 4 })])
  );
  await expect(row(page)).toBeVisible();

  denied = true;
  await page.getByRole('button', { name: 'Tải lại' }).click();
  const forbidden = page.getByTestId('state-forbidden');
  await expect(forbidden).toContainText('Chỉ quản trị viên Ship Dễ');
  await expect(forbidden).toContainText('corr-403');
  await expect(page.getByTestId('revision-table')).toHaveCount(0);
  await expect(page.getByTestId('live-revision')).toHaveCount(0);
  await expect(page.getByText(SECRET)).toHaveCount(0);

  denied = false;
  await page.getByRole('button', { name: 'Kiểm tra lại quyền' }).click();
  await expect(row(page)).toBeVisible();
  expect(seen).toHaveLength(3);
});

test('AC-ADM-01-10: an expired session signs out and offers sign-in', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'));
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  await expect(page.getByTestId('revision-table')).toHaveCount(0);
  expect(await storedToken(page)).toBeNull();
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>login</title>' })
  );
  await page.getByRole('link', { name: 'Đăng nhập' }).click();
  await expect(page).toHaveTitle('login');
});

test('AC-ADM-01-10: a 401 for a session another tab replaced keeps the newer login', async ({
  page,
}) => {
  allow(page, 401);
  let release: () => void = () => {};
  const held = new Promise<void>((done) => (release = done));
  const seen = await serve(page, async () => {
    await held;
    return failure(401, 'SESSION_INVALID');
  });
  await expect.poll(() => seen.length).toBe(1);
  await page.evaluate(() => localStorage.setItem('shipde_token', 'newer-token'));
  release();
  await page.waitForTimeout(300);
  expect(await storedToken(page)).toBe('newer-token');
  await expect(page.getByTestId('revision-table')).toHaveCount(0);
});

test('AC-ADM-01-10: 503 shows a retry with the correlation ID and never the server text', async ({
  page,
}) => {
  allow(page, 503);
  let down = true;
  await serve(page, () => (down ? failure(503, 'SERVICE_UNAVAILABLE') : list([revision(LIVE)])));
  const error = page.getByTestId('state-error');
  await expect(error).toContainText('Chưa tải được danh sách phiên bản danh mục.');
  await expect(error).toContainText('corr-503');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  down = false;
  await error.getByRole('button', { name: 'Thử lại' }).click();
  await expect(row(page)).toBeVisible();
});

test('AC-ADM-01-10: off-contract answers are errors, never partial data', async ({ page }) => {
  const bad = [
    list([{ ...revision(LIVE), rows: [{ name: 'GHN' }] }]),
    list([revision(LIVE, { mappings: 1, unmapped_mappings: 2 })]),
    list([{ ...revision('CATALOG-2026-12-01'), live: true }]),
    list([revision(LIVE)], true),
  ];
  let n = 0;
  await serve(page, () => (n < bad.length ? bad[n++] : list([revision(LIVE)])));
  for (let i = 0; i < bad.length; i += 1) {
    await expect.poll(() => n).toBe(i + 1);
    await expect(page.getByTestId('state-error')).toBeVisible();
    await expect(page.getByTestId('revision-table')).toHaveCount(0);
    await page.getByRole('button', { name: 'Thử lại' }).click();
  }
  await expect(row(page)).toBeVisible();
});

test('a legacy session signs out and restores across tabs', async ({ page, context }) => {
  const seen = await serve(page, () => list([revision(LIVE)]));
  await expect(row(page)).toBeVisible();

  const other = await context.newPage();
  await other.route(`${ORIGIN}/`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Other tab</title>' })
  );
  await other.goto(`${ORIGIN}/`);
  await other.evaluate(() => localStorage.removeItem('shipde_token'));
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(row(page)).toHaveCount(0);

  await other.evaluate(() => localStorage.setItem('shipde_token', 'operator-token'));
  await expect(row(page)).toBeVisible();
  expect(seen).toHaveLength(2);
  expect(await page.evaluate(() => localStorage.getItem('shipde_session_ref'))).toBeNull();
});

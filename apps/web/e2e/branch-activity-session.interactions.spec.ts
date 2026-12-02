import { test, expect } from '@playwright/test';
import {
  allow,
  bundleBranchesPage,
  event,
  failure,
  mountBranches,
  open,
  page1,
  problemsOf,
} from './branch-activity-fixtures';

// FEAT-COM-07 Slice B: history follows the current session and the current branch state.
let script: string;
test.beforeAll(async () => {
  script = await bundleBranchesPage();
});
test.beforeEach(async ({ page }) => mountBranches(page, script));
test.afterEach(async ({ page }) => {
  expect(problemsOf(page)).toEqual([]);
});

const signInElsewhere = (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    const oldValue = localStorage.getItem('shipde_token');
    localStorage.setItem('shipde_token', 'tenant-b-session');
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'shipde_token', oldValue, newValue: 'tenant-b-session' })
    );
  });

test('AC-COM-07-11: another tab signing in drops the previous tenant history', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  let started!: () => void;
  const heldStarted = new Promise<void>((done) => (started = done));
  let delivered!: () => void;
  const answered = new Promise<void>((done) => (delivered = done));
  let holdTenantA = false;
  const panel = await open(page, async (route) => {
    const tenantA = route.request().headers()['authorization'] === 'Bearer ui-test-session';
    if (tenantA && holdTenantA) {
      holdTenantA = false;
      started();
      await held;
      await route.fulfill(page1([event(1)], null)).catch(() => undefined);
      return delivered();
    }
    return route.fulfill(
      tenantA ? page1([event(1)], null) : page1([event(7, { correlation_id: 'tenant-b' })], null)
    );
  });
  await expect(panel).toContainText('origin-1');
  await signInElsewhere(page);
  await expect(panel).toContainText('tenant-b');
  await expect(panel).not.toContainText('origin-1');
  // A request sent with tenant A's session and answered after tenant B signs in never shows.
  holdTenantA = true;
  await page.evaluate(() => {
    localStorage.setItem('shipde_token', 'ui-test-session');
    window.dispatchEvent(new StorageEvent('storage', { key: 'shipde_token' }));
  });
  await heldStarted;
  await signInElsewhere(page);
  release();
  await answered;
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  await expect(panel).toContainText('tenant-b');
  await expect(panel).not.toContainText('origin-1');
});

test('AC-COM-07-11: another tab signing out asks to sign in again', async ({ page }) => {
  allow(page, 401);
  const panel = await open(page, (route) =>
    route.fulfill(
      route.request().headers()['authorization'] === 'Bearer ui-test-session'
        ? page1([event(1)], null)
        : failure(401, 'SESSION_INVALID', 'signed-out')
    )
  );
  await expect(panel).toContainText('origin-1');
  await page.evaluate(() => {
    const oldValue = localStorage.getItem('shipde_token');
    localStorage.removeItem('shipde_token');
    window.dispatchEvent(
      new StorageEvent('storage', { key: 'shipde_token', oldValue, newValue: null })
    );
  });
  await expect(panel.getByTestId('activity-session')).toBeVisible();
  await expect(panel.getByTestId('activity-loading')).toHaveCount(0);
  await expect(panel).not.toContainText('origin-1');
});

test('AC-COM-07-10: reopening or refreshing reads the history again', async ({ page }) => {
  let calls = 0;
  const panel = await open(page, (route) => {
    calls++;
    return route.fulfill(page1([event(calls, { correlation_id: `read-${calls}` })], null));
  });
  await expect(panel).toContainText('read-1');
  const opener = page.getByRole('button', { name: 'Lịch sử hoạt động Kho Tổng' });
  await opener.click();
  await expect(panel).toContainText('read-2');
  await expect(panel).not.toContainText('read-1');
  await expect(panel.getByRole('heading', { level: 2 })).toBeFocused();
  // Branch mutations end with a list refresh; the open history is read again with it.
  await page.getByTestId('refresh-branches-button').click();
  await expect(panel).toContainText('read-3');
  expect(calls).toBe(3);
});

test('AC-COM-07-12: no restart notice when the restarted page fails', async ({ page }) => {
  allow(page, 400, 503);
  let firstPages = 0;
  const panel = await open(page, (route, cursor) => {
    if (cursor) return route.fulfill(failure(400, 'VALIDATION_ERROR', 'cursor-correlation'));
    firstPages++;
    return route.fulfill(
      firstPages === 1 ? page1([event(1)], 'stale') : failure(503, 'UNAVAILABLE', 'restart-failed')
    );
  });
  await panel.getByRole('button', { name: 'Tải thêm' }).click();
  await expect(panel.getByTestId('activity-error')).toContainText('restart-failed');
  await expect(panel).not.toContainText('đã được tải lại');
});

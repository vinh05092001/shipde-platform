import { test, expect } from '@playwright/test';
import {
  allow,
  failure,
  item,
  list,
  registerWorkboxHarness,
  serve,
} from './exception-workbox-fixtures';

// FEAT-EXC-02 Slice B (D9, D10): a list request superseded by a filter change is never cancelled
// before its status line, so its 403 still locks the screen and its 401 still signs out.
registerWorkboxHarness();

for (const status of [403, 401] as const) {
  test(`a superseded list request's late ${status} still applies after the replacement's 200`, async ({
    page,
  }) => {
    allow(page, status);
    let releaseFirst: (() => void) | undefined;
    const firstHeld = new Promise<void>((done) => {
      releaseFirst = done;
    });
    const seen = await serve(page, {
      list: async (url) => {
        if (url.searchParams.has('type')) return list([item(1)]);
        // The unfiltered request gets no status line until the test releases it.
        await firstHeld;
        return failure(status, status === 403 ? 'FORBIDDEN' : 'SESSION_INVALID');
      },
    });
    await expect.poll(() => seen.length).toBe(1);
    await page.getByLabel('Loại ngoại lệ', { exact: true }).selectOption('DELIVERY_FAIL');
    await expect(page.getByTestId(`exception-row-${item(1).id}`)).toBeVisible();
    releaseFirst?.();
    if (status === 403) {
      await expect(page.getByTestId('state-forbidden')).toContainText('corr-403');
      await expect(page.getByTestId('exception-table')).toHaveCount(0);
      await expect(page.getByLabel('Loại ngoại lệ', { exact: true })).toHaveCount(0);
    } else {
      await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
      await expect(page.getByTestId('signed-out')).toContainText('corr-401');
      expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
    }
    expect(seen).toHaveLength(2);
  });
}

// Review round 7: a /me denial's body code is shown while /roles never answers.
for (const status of [401, 403] as const) {
  test(`a /me ${status} body code is shown while /roles stalls`, async ({ page }) => {
    allow(page, status);
    const seen = await serve(page, {
      me: () => failure(status, status === 403 ? 'FORBIDDEN' : 'SESSION_INVALID'),
      roles: () => null,
      list: () => list([]),
    });
    if (status === 403) {
      await expect(page.getByTestId('state-forbidden')).toContainText(`corr-${status}`);
    } else {
      await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
      await expect(page.getByTestId('signed-out')).toContainText(`corr-${status}`);
    }
    expect(seen).toHaveLength(0);
  });
}

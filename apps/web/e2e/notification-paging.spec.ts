import { expect, test } from '@playwright/test';
import { installApi, notice, ok, signIn } from './notification-fixtures';

test('AC-COM-09-06: the next page keeps the filters, repeats no notice and drops a late page', async ({
  page,
}) => {
  await signIn(page);
  let release = () => {};
  let held = Promise.resolve();
  const calls = await installApi(page, {
    'GET /notifications/unread-count': (route) => ok(route, { unread_count: 2 }),
    'GET /notifications': async (route, url) => {
      if (!url.searchParams.has('cursor'))
        return ok(route, { items: [notice(1)], next_cursor: 'fixture-cursor' });
      await held;
      return ok(route, { items: [notice(1), notice(2)], next_cursor: null });
    },
  });
  const more = page.getByRole('button', { name: 'Tải thêm' });
  await page.goto('/settings/notifications');
  await page.getByLabel('Chỉ chưa đọc').check();
  await more.click();
  await expect(page.getByTestId('notice')).toHaveCount(2);
  const last = () => calls.filter((call) => call.key === 'GET /notifications').at(-1)?.search;
  expect(last()).toBe('?unread_only=true&cursor=fixture-cursor');

  // A page requested under the old filters must not join the list for the new ones.
  held = new Promise<void>((resolve) => (release = resolve));
  await page.reload();
  const late = page.waitForResponse((response) => response.url().includes('cursor='));
  await more.click();
  await page.getByLabel('Chỉ chưa đọc').check();
  await expect.poll(last).toBe('?unread_only=true');
  await expect(page.getByTestId('notice')).toHaveCount(1);
  release();
  await (await late).finished();
  await expect(more).toHaveAttribute('aria-disabled', 'false');
  await expect(page.getByTestId('notice')).toHaveCount(1);
});

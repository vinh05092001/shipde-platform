import { expect, test } from '@playwright/test';
import { delivery, installApi, notice, ok, signIn } from './notification-fixtures';

// AC-COM-09-12: "Tải thêm" leaves the page after the last page, so keyboard focus must
// land on the list instead of falling back to the document.
const nextPage =
  (first: unknown, second: unknown) => (route: Parameters<typeof ok>[0], url: URL) =>
    url.searchParams.has('cursor')
      ? ok(route, { items: [second], next_cursor: null })
      : ok(route, { items: [first], next_cursor: 'fixture-cursor' });

test('the notification center keeps keyboard focus after the last page', async ({ page }) => {
  await signIn(page);
  await installApi(page, {
    'GET /notifications/unread-count': (route) => ok(route, { unread_count: 2 }),
    'GET /notifications': nextPage(notice(1), notice(2)),
  });
  await page.goto('/settings/notifications');
  await page.getByRole('button', { name: 'Tải thêm' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('notice')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Tải thêm' })).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Danh sách thông báo' })).toBeFocused();
});

test('the recovery screen keeps keyboard focus after the last page', async ({ page }) => {
  await signIn(page);
  await installApi(page, {
    'GET /admin/notification-deliveries': nextPage(delivery(1), delivery(2)),
  });
  await page.goto('/admin/jobs/notification-deliveries');
  await page.getByRole('button', { name: 'Tải thêm' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Email mẫu 2')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Tải thêm' })).toHaveCount(0);
  await expect(page.getByRole('list', { name: 'Email cần xử lý' })).toBeFocused();
});

// Focus the user moves away while the last page is loading is not taken back.
const delayedLastPage =
  (first: unknown, second: unknown, held: Promise<void>) =>
  async (route: Parameters<typeof ok>[0], url: URL) => {
    if (!url.searchParams.has('cursor'))
      return ok(route, { items: [first], next_cursor: 'fixture-cursor' });
    await held;
    return ok(route, { items: [second], next_cursor: null });
  };

for (const screen of [
  {
    name: 'notification center',
    path: '/settings/notifications',
    list: 'Danh sách thông báo',
    routes: (held: Promise<void>) => ({
      'GET /notifications/unread-count': (route: Parameters<typeof ok>[0]) =>
        ok(route, { unread_count: 2 }),
      'GET /notifications': delayedLastPage(notice(1), notice(2), held),
    }),
  },
  {
    name: 'recovery screen',
    path: '/admin/jobs/notification-deliveries',
    list: 'Email cần xử lý',
    routes: (held: Promise<void>) => ({
      'GET /admin/notification-deliveries': delayedLastPage(delivery(1), delivery(2), held),
    }),
  },
]) {
  test(`the ${screen.name} leaves focus where the user moved it during the last page`, async ({
    page,
  }) => {
    await signIn(page);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const reply = page.waitForResponse((response) => response.url().includes('cursor='));
    await installApi(page, screen.routes(held));
    await page.goto(screen.path);
    const more = page.getByRole('button', { name: 'Tải thêm' });
    await more.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Shift+Tab');
    // While loading, the paging button reads "Đang tải…"; focus must now be elsewhere.
    const moved = await page.evaluate(() => {
      const element = document.activeElement;
      if (!element || element === document.body) return 'lost';
      if (/Tải thêm|Đang tải/.test(element.textContent ?? '')) return 'paging button';
      element.setAttribute('data-moved-focus', '');
      return 'moved';
    });
    expect(moved).toBe('moved');
    release();
    await (await reply).finished();
    await expect(more).toHaveCount(0);
    await expect(page.locator('[data-moved-focus]')).toBeFocused();
    await expect(page.getByRole('list', { name: screen.list })).not.toBeFocused();
  });
}

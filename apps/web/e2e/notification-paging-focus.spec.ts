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

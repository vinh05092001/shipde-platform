import { expect, test } from '@playwright/test';
import type { NotificationEventType } from '@shipde/contracts';
import { buildFixtureNotificationEnvelope } from '../../../packages/testkit/src/notifications';
import { buildSafeNotificationSnapshot } from '../../worker/src/notifications/notification.snapshot';
import {
  checkState,
  fail,
  installApi,
  notice,
  ok,
  signIn,
  type Handler,
} from './notification-fixtures';

const profile = (over = {}) => ({
  id: 'u',
  merchant_id: 'm',
  email: 'fixture@example.test',
  email_usable: true,
  full_name: 'Người dùng mẫu',
  role: 'OWNER',
  language: 'vi',
  timezone: 'Asia/Ho_Chi_Minh',
  notification_preferences: {
    channels: { email: true, in_app: true, push: true },
    digest_window_minutes: 15,
    subscriptions: {},
  },
  ...over,
});

test('AC-COM-09-02: an unusable email is explained without a resend control', async ({
  page,
}, info) => {
  await signIn(page);
  const routes: Record<string, Handler> = {
    'GET /me': (route) => ok(route, profile({ email: null, email_usable: false })),
    'GET /notifications/unread-count': (route) => ok(route, { unread_count: 0 }),
    'GET /notifications': (route) => ok(route, { items: [], next_cursor: null }),
  };
  await installApi(page, routes);
  await page.goto('/settings/notifications');
  const banner = page.getByTestId('email-unusable');
  await expect(banner).toBeVisible();
  await checkState(page, info, 'center-email-unusable');
  await banner.getByRole('link').click();

  await expect(page).toHaveURL('/settings/profile');
  await expect(banner).toContainText('liên hệ quản trị viên');
  await expect(banner.getByRole('button')).toHaveCount(0);
  await expect(page.getByLabel('Email đăng nhập')).toHaveValue('Chưa có email');
  await expect(page.getByText('Web Push')).toHaveCount(0);
  await expect(page.locator('input[type=checkbox]:disabled')).toHaveCount(3);
  await expect(page.getByRole('heading', { level: 1, name: 'Hồ sơ cá nhân' })).toHaveCount(1);
  await checkState(page, info, 'profile-form', '#personal-profile');
  await checkState(page, info, 'profile-email-unusable', '[data-testid="email-unusable"]');

  routes['GET /me'] = (route) => ok(route, profile());
  await page.reload();
  await expect(page.getByLabel('Email đăng nhập')).toHaveValue('fixture@example.test');
  await expect(banner).toHaveCount(0);
});

test('AC-COM-09-03: preferences are saved, reloaded from the server, and refusals are shown', async ({
  page,
}) => {
  await signIn(page);
  // Not the default of 15, so a lost value shows up in the saved request
  let stored = profile({
    notification_preferences: {
      ...profile().notification_preferences,
      digest_window_minutes: 30,
    },
  });
  const routes: Record<string, Handler> = {
    'GET /me': (route) => ok(route, stored),
    'PATCH /me': (route) =>
      fail(route, 400, 'internal error', { code: 'CANNOT_DISABLE_CRITICAL_NOTIFICATIONS' }),
  };
  const calls = await installApi(page, routes);
  await page.goto('/settings/profile');
  const email = page.getByRole('checkbox', { name: 'Email tóm tắt' });
  const save = page.getByRole('button', { name: 'Lưu thay đổi' });
  await email.uncheck();
  await save.click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'Không thể tắt thông báo bắt buộc' })
  ).toBeVisible();
  await expect(page.getByText('Đã cập nhật thông tin cá nhân')).toHaveCount(0);

  routes['PATCH /me'] = (route) => {
    stored = { ...stored, ...route.request().postDataJSON() };
    return ok(route, stored);
  };
  await email.uncheck();
  await expect(page.getByText('Digest interval')).toHaveCount(0);
  await save.click();
  await expect(page.getByText('Đã cập nhật thông tin cá nhân thành công')).toBeVisible();
  await page.reload();
  await expect(email).not.toBeChecked();
  // `push` and the digest interval have no control, so they are left out and the server keeps them
  const sent = (calls.filter((call) => call.key === 'PATCH /me').at(-1)?.body as any)
    ?.notification_preferences;
  expect(sent.channels).toEqual({ email: false, in_app: true });
  expect(sent).not.toHaveProperty('digest_window_minutes');
  expect(sent.subscriptions).toMatchObject({
    security_alerts: true,
    create_unknown: true,
    claim_deadline_warning: true,
  });
});

test('a profile that fails to load cannot be saved over real preferences', async ({
  page,
}, info) => {
  await signIn(page);
  const routes: Record<string, Handler> = { 'GET /me': (route) => fail(route, 500) };
  await installApi(page, routes);
  await page.goto('/settings/profile');
  await expect(page.getByTestId('state-error')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Lưu thay đổi' })).toHaveCount(0);
  await checkState(page, info, 'profile-error', '[data-testid="state-error"]');

  routes['GET /me'] = (route) => fail(route, 403, 'private server detail');
  await page.getByTestId('state-error').getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('state-forbidden')).toContainText('Bạn không có quyền xem hồ sơ');
  await expect(page.getByText('private server detail')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Lưu thay đổi' })).toHaveCount(0);
  routes['GET /me'] = (route) => ok(route, profile());
  await page.getByTestId('state-forbidden').getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByRole('button', { name: 'Lưu thay đổi' })).toBeVisible();
});

test('legacy settings keeps the notification center reachable', async ({ page }, info) => {
  await signIn(page);
  await installApi(page, {
    'GET /notifications/unread-count': (route) => ok(route, { unread_count: 0 }),
    'GET /notifications': (route) => ok(route, { items: [], next_cursor: null }),
  });
  await page.goto('/?view=settings');
  await expect(page).toHaveURL(/\/settings\/shop$/);
  await page.locator('summary').filter({ hasText: 'Menu tài khoản' }).click();
  const open = page
    .locator('.shell-user-content')
    .getByRole('link', { name: 'Thông báo', exact: true });
  await expect(open).toHaveAttribute('href', '/settings/notifications');
  await open.click();
  await expect(page.getByText('Bạn chưa có thông báo nào')).toBeVisible();
  await checkState(page, info, 'shop-notification-center');
  await expect(page.getByRole('link', { name: 'Hàng đợi thông báo' })).toHaveAttribute(
    'href',
    '/admin/jobs/notification-deliveries'
  );
});

test('AC-COM-09-07 and AC-COM-09-15: fixture notices keep the worker wording and recover safely', async ({
  page,
}, info) => {
  await signIn(page);
  // Fixture events only (D1). The text comes from the worker's own renderer.
  const events: NotificationEventType[] = [
    'EVT-COM-09-03',
    'EVT-COM-09-04',
    'EVT-COM-09-05',
    'EVT-COM-09-14',
    'EVT-COM-09-12',
  ];
  const items = events.map((event, index) => {
    const envelope = buildFixtureNotificationEnvelope(event, { merchantId: 'm' });
    const { title, body, linkPath } = buildSafeNotificationSnapshot(envelope);
    return notice(index + 1, {
      event_type: event,
      title,
      body,
      link_path: linkPath,
      source_type: envelope.source.type,
      source_id: envelope.source.id,
    });
  });
  const routes: Record<string, Handler> = {
    'GET /notifications/unread-count': (route) => ok(route, { unread_count: items.length }),
    'GET /notifications': (route) => ok(route, { items, next_cursor: null }),
    'GET /carrier-accounts': (route) => ok(route, []),
    // The owner's real grants include the carrier reads, so /settings/carriers mounts and the
    // carrier-accounts API (not the page gate) is what refuses once access is removed below.
    'GET /roles': (route) =>
      ok(route, {
        roles: [
          {
            id: 'r',
            code: 'OWNER',
            is_system: true,
            permissions: [
              { code: 'claim:verify_submit' },
              { code: 'iam:connect_observe_token' },
              { code: 'iam:carrier_catalog:read' },
            ],
          },
        ],
      }),
  };
  const calls = await installApi(page, routes);
  await page.goto('/settings/notifications');
  const rows = page.getByTestId('notice');
  await expect(rows).toHaveCount(5);
  const wording = [
    'không có hãng vận chuyển khả dụng',
    'timeout',
    'Cần đối chiếu trạng thái hãng trước khi thao tác lại',
    'chưa có chứng từ thu tiền ngân hàng',
    'mức bằng chứng: verified',
  ];
  for (const [index, text] of wording.entries()) {
    await expect(rows.nth(index)).toContainText(text);
    // The only command is marking as read, so no notice can repeat a carrier or claim action.
    await expect(rows.nth(index).getByRole('button')).toHaveText(['Đánh dấu đã đọc']);
  }
  await checkState(page, info, 'center-source-wording');

  // Authorized destination, then the same destination after access is removed.
  await rows.nth(1).getByRole('link').click();
  await expect(page).toHaveURL('/settings/carriers');
  await expect(page.getByTestId('accounts-forbidden')).toHaveCount(0);
  routes['GET /carrier-accounts'] = (route) => fail(route, 403);
  await page.goto('/settings/notifications');
  await rows.nth(1).getByRole('link').click();
  const forbidden = page.getByTestId('accounts-forbidden');
  await expect(forbidden).toBeVisible();
  await checkState(page, info, 'carriers-forbidden', '[data-testid="accounts-forbidden"]');
  await forbidden.getByRole('link', { name: 'Mở trang Thông báo' }).click();
  await expect(rows).toHaveCount(5);

  // Destinations that are not built yet open the shared 404, with no record data. This shows
  // safe failure only; reaching those authorized destinations is deferred (AC-COM-09-15 note).
  for (const index of [0, 2, 3, 4]) {
    await rows.nth(index).getByRole('link').click();
    const notFound = page.getByTestId('state-not-found');
    await expect(notFound).toBeVisible();
    await expect(notFound).not.toContainText(items[index].source_id);
    if (index === 0) await checkState(page, info, 'not-found');
    await notFound.getByRole('link').click();
    await expect(rows).toHaveCount(5);
  }
  expect(calls.filter((call) => call.key.startsWith('POST'))).toEqual([]);
});

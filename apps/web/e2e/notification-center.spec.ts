import { expect, test } from '@playwright/test';
import {
  checkState,
  fail,
  installApi,
  notice,
  ok,
  reply,
  signIn,
  token,
  type Handler,
} from './notification-fixtures';

const CENTER = '/settings/notifications';
const count =
  (value: number): Handler =>
  (route) =>
    ok(route, { unread_count: value });
const list =
  (items: unknown[], next: string | null = null): Handler =>
  (route) =>
    ok(route, { items, next_cursor: next });

test.describe('AC-COM-09-12: notification center states', () => {
  test('loading, populated, partial, empty and filtered-empty', async ({ page }, info) => {
    await signIn(page);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const routes: Record<string, Handler> = {
      'GET /notifications/unread-count': count(1),
      'GET /notifications': async (route) => {
        await held;
        return ok(route, {
          items: [
            notice(1, { severity: 'critical' }),
            notice(2, {
              read_at: '2026-12-01T19:00:00.000Z',
              status: 'RESOLVED',
              digest_count: 3,
              severity: 'medium',
            }),
          ],
          next_cursor: null,
        });
      },
    };
    const calls = await installApi(page, routes);
    await page.goto(CENTER);
    await expect(page.getByText('Đang tải thông báo')).toBeAttached();
    await checkState(page, info, 'center-loading');
    release();

    const first = page.getByTestId('notice').first();
    await expect(first).toContainText('Nghiêm trọng');
    await expect(first).toContainText('Chưa đọc');
    // 18:30 UTC on 1 December is 01:30 on 2 December in the recipient's timezone.
    await expect(first.locator('time')).toContainText('01:30');
    await expect(page.getByTestId('notice').last()).toContainText('Đã xử lý');
    await expect(page.getByTestId('notice').last()).toContainText('Gộp 3 sự kiện');
    await expect(page.getByTestId('email-unusable')).toHaveCount(0);
    await checkState(page, info, 'center-populated');

    // Category options are limited to live producers, and filters go to the server.
    const category = page.getByLabel('Nhóm sự kiện');
    await expect(category.locator('option')).toHaveText(['Tất cả', 'Bảo mật/tài khoản']);
    routes['GET /notifications'] = list([]);
    await category.selectOption('EVT-COM-09-01');
    await expect(page.getByText('Không có thông báo nào khớp bộ lọc')).toBeVisible();
    expect(calls.filter((call) => call.key === 'GET /notifications').at(-1)?.search).toBe(
      '?event_type=EVT-COM-09-01'
    );
    await checkState(page, info, 'center-filtered-empty');
    await page.getByRole('button', { name: 'Xóa bộ lọc' }).click();
    await expect(page.getByText('Bạn chưa có thông báo nào')).toBeVisible();
    await checkState(page, info, 'center-empty');

    routes['GET /notifications'] = list([notice(1)]);
    routes['GET /me'] = (route) => fail(route, 500);
    await page.reload();
    await expect(page.getByTestId('profile-partial')).toBeVisible();
    await expect(page.getByTestId('notice').locator('time')).toContainText('(UTC)');
    await checkState(page, info, 'center-partial');
  });

  test('server error shows the correlation ID and recovers on retry and on reconnect', async ({
    page,
  }, info) => {
    await signIn(page);
    const routes: Record<string, Handler> = {
      'GET /notifications/unread-count': count(1),
      'GET /notifications': (route) => fail(route, 500, 'internal secret text'),
    };
    await installApi(page, routes);
    await page.goto(CENTER);
    const error = page.getByTestId('state-error');
    await expect(error).toContainText('fixture-correlation');
    await expect(error).not.toContainText('internal secret text');
    await checkState(page, info, 'center-error');

    routes['GET /notifications'] = (route) => route.abort();
    await error.getByRole('button', { name: 'Thử lại' }).click();
    await expect(error).toContainText('Không kết nối được máy chủ');
    await checkState(page, info, 'center-offline');

    routes['GET /notifications'] = list([notice(1)]);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByTestId('notice')).toHaveCount(1);
  });

  test('AC-COM-09-09: 401, 403 and signed-out sessions show no notices', async ({ page }, info) => {
    const routes: Record<string, Handler> = {
      'GET /notifications/unread-count': count(1),
      'GET /notifications': list([notice(1)]),
      [`POST /notifications/${notice(1).id}/read`]: (route) => fail(route, 401),
    };
    const calls = await installApi(page, routes);
    await page.goto(CENTER);
    await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
    await checkState(page, info, 'center-unauthenticated');
    expect(calls).toEqual([]);

    await signIn(page);
    await page.reload();
    // A session that expires during an action also removes the notices on screen.
    await page.getByRole('button', { name: 'Đánh dấu đã đọc' }).click();
    await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
    await expect(page.getByTestId('notice')).toHaveCount(0);

    routes['GET /notifications'] = (route) => fail(route, 403, 'Cần hoàn tất bảo mật');
    await page.reload();
    const forbidden = page.getByTestId('state-forbidden');
    await expect(forbidden).toContainText('Cần hoàn tất bảo mật');
    await checkState(page, info, 'center-forbidden');

    routes['GET /notifications'] = list([notice(1)]);
    await forbidden.getByRole('button', { name: 'Kiểm tra lại quyền' }).click();
    await expect(page.getByTestId('notice')).toHaveCount(1);

    routes['GET /notifications'] = (route) => fail(route, 401);
    await page.reload();
    await page.getByTestId('state-unauthenticated').getByRole('link').click();
    await expect(page).toHaveURL('/');
    expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  });

  test('switching shops inside the app refetches and drops late answers', async ({
    page,
    baseURL,
  }) => {
    if (!baseURL) throw new Error('The production Next server is required');
    // Mirror production's same-site web/API topology while retaining different origins (ports).
    const consoleUrl = new URL(baseURL);
    const api = new URL(process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001');
    if (!['localhost', '127.0.0.1'].includes(api.hostname))
      throw new Error('A loopback API hostname is required for this fixture');
    consoleUrl.hostname = api.hostname;
    const cookieName = '__Host-shipde_session';
    const shopBSid = '22222222-2222-4222-8222-222222222222';
    const shopBToken = [
      'v1',
      Buffer.from(JSON.stringify({ sid: shopBSid, exp: 4_102_444_800 })).toString('base64url'),
      'test-only',
    ].join('.');
    await signIn(page, 'a');
    let releaseA = () => {};
    const heldA = new Promise<void>((resolve) => (releaseA = resolve));
    const calls = await installApi(page, {
      'GET /notifications/unread-count': count(1),
      'GET /notifications': async (route, url) => {
        const headers = await route.request().allHeaders();
        const isA = headers.authorization === `Bearer ${token('a')}`;
        const isB =
          !headers.authorization &&
          headers['x-shipde-session'] === shopBSid &&
          headers.cookie?.split('; ').includes(`${cookieName}=${shopBToken}`);
        if (!isA && !isB) {
          return fail(route, 401, 'Phiên đăng nhập không hợp lệ');
        }
        if (url.searchParams.has('cursor')) await heldA;
        return ok(route, {
          items: [
            notice(url.searchParams.has('cursor') ? 2 : 1, {
              title: url.searchParams.has('cursor')
                ? 'Phản hồi đến muộn của shop A'
                : isA
                  ? 'Dữ liệu shop A'
                  : 'Dữ liệu shop B',
            }),
          ],
          next_cursor: isA ? 'fixture-cursor' : null,
        });
      },
    });
    await page.route(/\/auth\/login$/, (route) =>
      route.request().method() === 'OPTIONS'
        ? reply(route, 204, {})
        : reply(
            route,
            200,
            {
              data: {
                status: 'AUTHENTICATED',
                access_token: shopBToken,
                user: { id: 'u2', merchant_id: 'm2', full_name: 'Người dùng B', role: 'OWNER' },
                merchant: { id: 'm2', name: 'Shop B' },
              },
            },
            {
              'set-cookie': `${cookieName}=${shopBToken}; Path=/; HttpOnly; Secure; SameSite=Lax`,
            }
          )
    );
    await page.goto(new URL(CENTER, consoleUrl).href);
    await expect(page.getByText('Dữ liệu shop A')).toBeVisible();
    // This request is not cancelled on leaving the page, so its answer really arrives late.
    const lateAnswer = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' && new URL(response.url()).searchParams.has('cursor')
    );
    await page.getByRole('button', { name: 'Tải thêm' }).click();
    await expect.poll(() => calls.some((call) => call.search.includes('cursor='))).toBe(true);

    // No reload happens from here on, so nothing clears the app's memory.
    await page.evaluate(() => Object.assign(window, { sameDocument: true }));
    await page.getByTestId('account-menu-trigger').click();
    await page.getByRole('menuitem', { name: 'Đăng xuất' }).click();
    // An explicit sign-out lands on the login screen in the same document.
    await expect(page).toHaveURL(new URL('/', consoleUrl).href);
    await expect(page.getByText('Dữ liệu shop A')).toHaveCount(0);
    await page.getByPlaceholder('email@cuahang.vn hoặc 09xx.xxx.xxx').fill('b@example.test');
    await page.getByPlaceholder('••••••••').fill('fixture-password');
    await page.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await page.getByRole('link', { name: 'Thông báo', exact: true }).click();
    await expect(page.getByText('Dữ liệu shop B')).toBeVisible();

    releaseA();
    await (await lateAnswer).finished();
    await expect(page.getByTestId('notice')).toHaveCount(1);
    await expect(page.getByText('Dữ liệu shop A')).toHaveCount(0);
    expect(await page.evaluate(() => 'sameDocument' in window)).toBe(true);
    await expect(page.getByText('Phản hồi đến muộn của shop A')).toHaveCount(0);
    expect(calls.filter((call) => call.key === 'GET /notifications').at(-1)).toMatchObject({
      token: '',
      sessionId: shopBSid,
    });
    expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
    expect(await page.evaluate(() => document.cookie)).not.toContain(cookieName);
    expect(await page.context().cookies(api.origin)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: cookieName,
          httpOnly: true,
          secure: true,
          sameSite: 'Lax',
        }),
      ])
    );
  });
});

test.describe('AC-COM-09-06: read state', () => {
  test('mark read and read-all follow the server, and links never mark read', async ({ page }) => {
    await signIn(page);
    const items = [
      notice(1, { source_type: 'order', link_path: '/orders/fixture-1' }),
      notice(2, { link_path: '/\\evil.example' }),
      notice(3),
    ];
    const read = (id: string) => {
      items.find((item) => item.id === id)!.read_at = '2026-12-01T20:00:00.000Z';
    };
    const readPath = `POST /notifications/${items[0].id}/read`;
    const routes: Record<string, Handler> = {
      'GET /notifications/unread-count': (route) =>
        ok(route, { unread_count: items.filter((item) => !item.read_at).length }),
      'GET /notifications': (route) => ok(route, { items, next_cursor: null }),
      [readPath]: (route) => fail(route, 500),
      'POST /notifications/read-all': (route) => {
        items.forEach((item) => read(item.id));
        return ok(route, { updated_count: items.length });
      },
    };
    const calls = await installApi(page, routes);
    await page.goto(CENTER);
    const unread = page.getByTestId('unread-count');
    const first = page.getByTestId('notice').first();
    await expect(unread).toHaveText('3 thông báo chưa đọc');
    await expect(first.getByRole('link', { name: 'Mở đơn hàng' })).toHaveAttribute(
      'href',
      '/orders/fixture-1'
    );
    await expect(first).not.toContainText(items[0].source_id);
    await expect(page.getByTestId('notice').nth(1)).not.toContainText(items[1].source_id);
    await expect(page.getByTestId('notice').nth(1)).toContainText('không có liên kết hợp lệ');
    await expect(page.getByTestId('notice').nth(1).getByRole('link')).toHaveCount(0);

    // A missing destination opens the shared 404 without record data or a read request.
    await first.getByRole('link').click();
    await expect(page.getByTestId('state-not-found')).toBeVisible();
    await expect(page.locator('main')).not.toContainText('fixture-1');
    await page.getByTestId('state-not-found').getByRole('link').click();
    await expect(unread).toHaveText('3 thông báo chưa đọc');
    expect(calls.filter((call) => call.key.startsWith('POST'))).toEqual([]);

    // A failed command leaves the notice unread.
    await first.getByRole('button', { name: 'Đánh dấu đã đọc' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('action-error')).toContainText('fixture-correlation');
    await expect(first).toContainText('Chưa đọc');
    await expect(unread).toHaveText('3 thông báo chưa đọc');

    routes[readPath] = (route) => {
      read(items[0].id);
      return ok(route, { id: items[0].id, status: 'ACTIVE', read_at: items[0].read_at });
    };
    await first.getByRole('button', { name: 'Đánh dấu đã đọc' }).focus();
    await page.keyboard.press('Enter');
    await expect(first).toContainText('Đã đọc');
    await expect(first).not.toContainText('Đã xử lý');
    await expect(unread).toHaveText('2 thông báo chưa đọc');
    await expect(unread).toBeFocused();
    await expect(page.getByRole('status')).toContainText(['Đã đánh dấu thông báo là đã đọc.']);

    await page.getByRole('button', { name: 'Đánh dấu tất cả đã đọc' }).click();
    await expect(unread).toHaveText('0 thông báo chưa đọc');
    await page.reload();
    await expect(page.getByTestId('notice').last()).toContainText('Đã đọc');
    await expect(unread).toHaveText('0 thông báo chưa đọc');
  });
});

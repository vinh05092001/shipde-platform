import { expect, test } from '@playwright/test';
import {
  delivery,
  fail,
  installApi,
  notice,
  ok,
  signIn,
  type Handler,
} from './notification-fixtures';

// FEAT-COM-09 (AC-COM-09-06, 09 and 10): a refusal hides notices and deliveries already on screen,
// and an answer requested before the refusal or before a read cannot bring them back.
const CENTER = '/settings/notifications';
const RECOVERY = '/admin/jobs/notification-deliveries';
const page1 =
  (items: unknown[]): Handler =>
  (route) =>
    ok(route, { items, next_cursor: null });
const count =
  (value: number): Handler =>
  (route) =>
    ok(route, { unread_count: value });

/** A handler that answers only after `release()`. */
function held(answer: Handler) {
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const handler: Handler = async (route, url) => {
    await gate;
    return answer(route, url);
  };
  return { handler, release };
}

test('a count refused after a read hides the notices', async ({ page }) => {
  await signIn(page);
  const item = notice(1);
  const routes: Record<string, Handler> = {
    'GET /notifications': page1([item]),
    'GET /notifications/unread-count': count(1),
    [`POST /notifications/${item.id}/read`]: (route) =>
      ok(route, { id: item.id, status: 'ACTIVE', read_at: '2026-12-01T19:00:00.000Z' }),
  };
  await installApi(page, routes);
  await page.goto(CENTER);
  await expect(page.getByTestId('notice')).toHaveCount(1);

  routes['GET /notifications/unread-count'] = (route) => fail(route, 403, 'Đã mất quyền');
  await page.getByRole('button', { name: 'Đánh dấu đã đọc' }).click();
  await expect(page.getByTestId('state-forbidden')).toContainText('Đã mất quyền');
  await expect(page.getByTestId('notice')).toHaveCount(0);
});

test('checking access again after a refused read shows nothing until a new load is allowed', async ({
  page,
}) => {
  await signIn(page);
  const item = notice(1);
  const routes: Record<string, Handler> = {
    'GET /notifications': page1([item]),
    'GET /notifications/unread-count': count(1),
    [`POST /notifications/${item.id}/read`]: (route) => fail(route, 403),
  };
  await installApi(page, routes);
  await page.goto(CENTER);
  await page.getByRole('button', { name: 'Đánh dấu đã đọc' }).click();
  await expect(page.getByTestId('state-forbidden')).toBeVisible();

  const list = held(page1([item]));
  routes['GET /notifications'] = list.handler;
  await page.getByRole('button', { name: 'Kiểm tra lại quyền' }).click();
  await expect(page.getByTestId('state-forbidden')).toHaveCount(0);
  await expect(page.getByTestId('notice')).toHaveCount(0);
  list.release();
  await expect(page.getByTestId('notice')).toHaveCount(1);
});

test('a notice marked read leaves the unread-only list, and the count follows', async ({
  page,
}) => {
  await signIn(page);
  const item = notice(1);
  const routes: Record<string, Handler> = {
    'GET /notifications': page1([item]),
    'GET /notifications/unread-count': count(1),
    [`POST /notifications/${item.id}/read`]: (route) => {
      routes['GET /notifications'] = page1([]);
      routes['GET /notifications/unread-count'] = count(0);
      return ok(route, { id: item.id, status: 'ACTIVE', read_at: '2026-12-01T19:00:00.000Z' });
    },
  };
  const calls = await installApi(page, routes);
  await page.goto(CENTER);
  await page.getByLabel('Chỉ chưa đọc').check();
  await expect(page.getByTestId('notice')).toHaveCount(1);
  await page.getByRole('button', { name: 'Đánh dấu đã đọc' }).click();
  await expect(page.getByTestId('notice')).toHaveCount(0);
  await expect(page.getByTestId('unread-count')).toHaveText('0 thông báo chưa đọc');
  expect(calls.filter((call) => call.key === 'GET /notifications').at(-1)?.search).toContain(
    'unread_only=true'
  );
});

test('a delivery list requested before a refusal cannot show deliveries again', async ({
  page,
}) => {
  await signIn(page);
  const row = delivery(1);
  const LIST = 'GET /admin/notification-deliveries';
  const routes: Record<string, Handler> = {
    [LIST]: page1([row]),
    [`POST /admin/notification-deliveries/${row.id}/redeliver`]: (route) => fail(route, 403),
  };
  await installApi(page, routes);
  await page.goto(RECOVERY);
  await page.getByRole('button', { name: 'Xử lý', exact: true }).click();
  await page.getByRole('radio', { name: 'Cho phép gửi lần mới' }).check();
  await page.getByRole('checkbox').check();

  // A list refresh starts, the command is refused, then the earlier list answer arrives
  const list = held(page1([row]));
  routes[LIST] = list.handler;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.getByRole('button', { name: 'Lưu cách xử lý' }).click();
  await expect(page.getByTestId('state-forbidden')).toBeVisible();
  list.release();
  await page.waitForTimeout(500);
  await expect(page.getByTestId('state-forbidden')).toBeVisible();
  await expect(page.getByTestId('delivery')).toHaveCount(0);

  routes[LIST] = page1([row]);
  await page.getByRole('button', { name: 'Kiểm tra lại quyền' }).click();
  await expect(page.getByTestId('delivery')).toHaveCount(1);
});

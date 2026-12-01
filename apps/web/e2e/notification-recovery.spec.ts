import { expect, test, type Page } from '@playwright/test';
import {
  checkState,
  delivery,
  fail,
  installApi,
  ok,
  signIn,
  type Handler,
} from './notification-fixtures';

// FEAT-COM-09 D5 recovery screen (AC-COM-09-10 and AC-COM-09-12).
const RECOVERY = '/admin/jobs/notification-deliveries';
const LIST = 'GET /admin/notification-deliveries';
const row = delivery(1);
const COMMAND = `POST /admin/notification-deliveries/${row.id}/redeliver`;
const list =
  (items: unknown[], next: string | null = null): Handler =>
  (route) =>
    ok(route, { items, next_cursor: next });
const committed = (state: string, attempts: number) => ({
  id: row.id,
  state,
  attempts,
  provider_submission_id: row.provider_submission_id,
});

async function fillDialog(
  page: Page,
  resolution: 'Xác nhận email đã gửi' | 'Cho phép gửi lần mới'
) {
  await page.getByRole('button', { name: 'Xử lý', exact: true }).click();
  await page.getByRole('radio', { name: resolution }).check();
  await page.getByRole('checkbox').check();
}
const submit = (page: Page) => page.getByRole('button', { name: 'Lưu cách xử lý' }).click();

test('states: loading, rows, no submission ID, empty and error', async ({ page }, info) => {
  await signIn(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const routes: Record<string, Handler> = {
    [LIST]: async (route) => {
      await held;
      return ok(route, {
        items: [
          row,
          delivery(2, {
            state: 'DEAD_LETTER',
            provider_submission_id: null,
            recipient_email_masked: null,
          }),
        ],
        next_cursor: null,
      });
    },
  };
  const calls = await installApi(page, routes);
  await page.goto(RECOVERY);
  await expect(page.getByText('Đang tải email cần xử lý')).toBeAttached();
  await checkState(page, info, 'recovery-loading');
  release();

  const rows = page.getByTestId('delivery');
  await expect(rows.first()).toContainText('f***@example.test');
  await expect(rows.first()).toContainText('fixture-submission-1');
  await expect(rows.last()).toContainText('Đã dừng gửi');
  await expect(rows.last()).toContainText('không có mã lần gửi');
  await expect(rows.last().getByRole('button')).toHaveCount(0);
  await checkState(page, info, 'recovery-rows');

  routes[LIST] = list([]);
  await page.getByLabel('Trạng thái').selectOption('DEAD_LETTER');
  await expect(page.getByText('Không có email nào cần xử lý')).toBeVisible();
  expect(calls.filter((call) => call.key === LIST).at(-1)?.search).toBe('?state=DEAD_LETTER');
  await checkState(page, info, 'recovery-empty');

  routes[LIST] = (route) => fail(route, 500);
  await page.getByRole('button', { name: 'Tải lại danh sách' }).click();
  await expect(page.getByTestId('state-error')).toContainText('fixture-correlation');
  await checkState(page, info, 'recovery-error');
});

test('a role the API refuses sees no delivery data and no menu entry', async ({ page }, info) => {
  await signIn(page, 'a', 'WAREHOUSE');
  const routes: Record<string, Handler> = { [LIST]: (route) => fail(route, 403) };
  await installApi(page, routes, 'WAREHOUSE');
  await page.goto(RECOVERY);
  await expect(page.getByTestId('state-forbidden')).toContainText('Chỉ chủ shop');
  await expect(page.getByTestId('delivery')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Thông báo', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Job/queue' })).toHaveCount(0);
  await checkState(page, info, 'recovery-forbidden');

  routes[LIST] = (route) => fail(route, 401);
  await page.getByRole('button', { name: 'Kiểm tra lại quyền' }).click();
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  await checkState(page, info, 'recovery-unauthenticated');
});

test('the dialog works by keyboard and sends nothing until the form is complete', async ({
  page,
}, info) => {
  await signIn(page);
  const calls = await installApi(page, { [LIST]: list([row]) });
  await page.goto(RECOVERY);
  const open = page.getByRole('button', { name: 'Xử lý', exact: true });
  await open.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Xử lý email thông báo' });
  await expect(dialog).toBeVisible();
  await checkState(page, info, 'recovery-dialog');
  await submit(page);
  await expect(dialog.getByRole('alert')).toContainText('Hãy chọn cách xử lý');
  await checkState(page, info, 'recovery-dialog-incomplete');
  for (let i = 0; i < 12; i += 1) {
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();
  expect(calls.filter((call) => call.key === COMMAND)).toEqual([]);
});

test('a lost answer stays unknown, and every retry sends the same command', async ({
  page,
}, info) => {
  await signIn(page);
  const routes: Record<string, Handler> = {
    [LIST]: list([row]),
    [COMMAND]: (route) => route.abort(),
  };
  const calls = await installApi(page, routes);
  const sent = () => calls.filter((call) => call.key === COMMAND).map((call) => call.body);
  await page.goto(RECOVERY);
  await fillDialog(page, 'Cho phép gửi lần mới');
  await submit(page);
  await expect(page.getByTestId('command-uncertain')).toBeVisible();
  await expect(page.getByTestId('outcome-committed')).toHaveCount(0);
  await expect(page.getByRole('radio', { name: 'Xác nhận email đã gửi' })).toBeDisabled();
  await checkState(page, info, 'recovery-uncertain-dialog');

  // The command survives closing the dialog, even when its row has left the list.
  routes[LIST] = list([]);
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await page.getByRole('button', { name: 'Tải lại danh sách' }).click();
  await expect(page.getByTestId('delivery')).toHaveCount(0);
  await checkState(page, info, 'recovery-uncertain-list');
  const reopen = async () => {
    await page.getByRole('button', { name: 'Xem lệnh', exact: true }).click();
    await page.getByRole('button', { name: 'Gửi lại đúng lệnh này' }).click();
  };
  routes[COMMAND] = (route) => fail(route, 503);
  await reopen();
  await expect(page.getByTestId('command-uncertain')).toContainText('fixture-correlation');
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();

  // Losing access does not settle the command either.
  routes[COMMAND] = (route) => fail(route, 403);
  await reopen();
  await expect(page.getByTestId('uncertain-while-denied')).toContainText('1 lệnh');
  await checkState(page, info, 'recovery-uncertain-denied');
  await page.getByRole('button', { name: 'Kiểm tra lại quyền' }).click();

  routes[COMMAND] = (route) => ok(route, committed('PENDING', 2));
  // Access is back, and the dialog for this command is still open.
  await page.getByRole('button', { name: 'Gửi lại đúng lệnh này' }).click();
  const outcome = page.getByTestId('outcome-committed');
  await expect(outcome).toContainText('xếp hàng cho lần thử 2');
  await expect(outcome).toContainText('Chưa có xác nhận email đã gửi');
  await expect(outcome.locator('..')).toBeFocused();
  await expect(page.getByTestId('uncertain-commands')).toHaveCount(0);
  await checkState(page, info, 'recovery-released');

  expect(sent()).toHaveLength(4);
  for (const body of sent()) expect(body).toEqual(sent()[0]);
  expect(sent()[0]).toMatchObject({
    expected_attempt: 1,
    expected_provider_submission_id: 'fixture-submission-1',
    resolution: 'RELEASE_FOR_RETRY',
    provider_message_id: null,
  });
});

test('a stale command shows the current row, is not resent, and gets a new key', async ({
  page,
}, info) => {
  await signIn(page);
  const changed = delivery(1, { attempts: 2, provider_submission_id: 'fixture-submission-new' });
  const routes: Record<string, Handler> = {
    [LIST]: list([row]),
    [COMMAND]: (route) => {
      routes[LIST] = list([changed]);
      return fail(route, 409, 'stale', {
        current_state: 'UNKNOWN',
        current_attempts: 2,
        current_provider_submission_id: 'fixture-submission-new',
      });
    },
  };
  const calls = await installApi(page, routes);
  const sent = () =>
    calls
      .filter((call) => call.key === COMMAND)
      .map((call) => call.body as Record<string, unknown>);
  await page.goto(RECOVERY);
  await fillDialog(page, 'Xác nhận email đã gửi');
  await submit(page);
  const rejected = page.getByTestId('outcome-rejected');
  await expect(rejected).toContainText('lần thử 2');
  await expect(rejected).toContainText('fixture-submission-new');
  await expect(page.getByTestId('delivery')).toContainText('fixture-submission-new');
  await checkState(page, info, 'recovery-stale');
  expect(sent()).toHaveLength(1);

  routes[COMMAND] = (route) => ok(route, committed('SENT', 2));
  await fillDialog(page, 'Xác nhận email đã gửi');
  await page.getByLabel('Mã email từ nhà cung cấp').fill('fixture-message');
  await submit(page);
  await expect(page.getByTestId('outcome-committed')).toContainText('không gửi thêm email');
  await checkState(page, info, 'recovery-marked-sent');
  expect(sent()).toHaveLength(2);
  expect(sent()[1]).toMatchObject({
    expected_attempt: 2,
    expected_provider_submission_id: 'fixture-submission-new',
    provider_message_id: 'fixture-message',
  });
  expect(sent()[1].idempotency_key).not.toBe(sent()[0].idempotency_key);
});

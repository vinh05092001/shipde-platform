import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';
import {
  ACTOR,
  BRANCH_A,
  allow,
  bundleBranchesPage,
  event,
  failure,
  mountBranches,
  open,
  page1,
  problemsOf,
} from './branch-activity-fixtures';

// FEAT-COM-07 Slice B interactions: every history control, state and recovery path.
let script: string;
test.beforeAll(async () => {
  script = await bundleBranchesPage();
});
test.beforeEach(async ({ page }) => mountBranches(page, script));
test.afterEach(async ({ page }) => {
  expect(problemsOf(page)).toEqual([]);
});
test('AC-COM-07-10: a read-only reader sees the recorded change and returns to the list', async ({
  page,
}) => {
  let auth = '';
  const panel = await open(page, (route) => {
    auth = route.request().headers()['authorization'] ?? '';
    return route.fulfill(
      page1(
        [
          event(1),
          event(2, {
            action: 'BRANCH_UPDATED',
            actor_id: null,
            correlation_id: null,
            before: null,
            after: null,
            change: 'unavailable',
          }),
          event(3, {
            action: 'BRANCH_UPDATED',
            before: null,
            after: null,
            change: 'protected',
            protected_changes: true,
          }),
        ],
        null,
        'read-correlation'
      )
    );
  });
  expect(auth).toBe('Bearer ui-test-session');
  await expect(panel.getByRole('heading', { level: 2 })).toBeFocused();
  const first = panel.getByTestId(`activity-entry-${event(1).id}`);
  await expect(first).toContainText('Tạm ngưng chi nhánh');
  await expect(first).toContainText(ACTOR);
  await expect(first).toContainText('02/12/2026');
  await expect(first).toContainText('00:30:05');
  await expect(first).toContainText('Đang hoạt động');
  await expect(first).toContainText('origin-1');
  await expect(panel).toContainText('Không có bằng chứng người thực hiện');
  await expect(panel).toContainText('Không có mã tra cứu được ghi nhận');
  await expect(panel).toContainText('Thay đổi các trường được bảo vệ');
  await expect(panel).toContainText('read-correlation');
  await expect(panel.getByRole('button', { name: 'Tải thêm' })).toHaveCount(0);
  expect(
    (await new AxeBuilder({ page }).include('[data-testid="branch-activity-panel"]').analyze())
      .violations
  ).toEqual([]);
  await panel.getByRole('button', { name: 'Đóng lịch sử' }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Lịch sử hoạt động Kho Tổng' })).toBeFocused();
});

test('AC-COM-07-11: loading, empty and first-page failure with retry', async ({ page }) => {
  allow(page, 503);
  let calls = 0;
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  const panel = await open(page, async (route) => {
    calls++;
    if (calls === 1) {
      await held;
      return route.fulfill(failure(503, 'SERVICE_UNAVAILABLE', 'fail-correlation'));
    }
    return route.fulfill(page1([], null));
  });
  await expect(panel.getByTestId('activity-loading')).toBeVisible();
  release();
  await expect(panel.getByTestId('activity-error')).toContainText('fail-correlation');
  await expect(panel).not.toContainText('unsafe backend diagnostic');
  await panel.getByRole('button', { name: 'Thử lại' }).click();
  await expect(panel.getByTestId('activity-empty')).toBeVisible();
  expect(calls).toBe(2);
});

test('AC-COM-07-11: a malformed envelope is not shown as history', async ({ page }) => {
  const panel = await open(page, (route) =>
    route.fulfill({
      json: {
        success: true,
        data: { items: [{ id: 'x' }], next_cursor: null },
        meta: { correlation_id: 'bad-shape' },
      },
    })
  );
  await expect(panel.getByTestId('activity-error')).toContainText('bad-shape');
  await expect(panel.getByRole('listitem')).toHaveCount(0);
});

test('AC-COM-07-11: a late answer for the previous branch never appears', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  let delivered!: () => void;
  const answered = new Promise<void>((done) => (delivered = done));
  const panel = await open(page, async (route) => {
    if (route.request().url().includes(BRANCH_A)) {
      await held;
      // The panel may already have aborted this request; deliver the late answer anyway.
      await route.fulfill(page1([event(1)], null)).catch(() => undefined);
      return delivered();
    }
    return route.fulfill(page1([event(9, { correlation_id: 'origin-b' })], null));
  });
  await page.getByRole('button', { name: 'Lịch sử hoạt động Chi nhánh Hà Nội' }).click();
  await expect(panel).toContainText('origin-b');
  release();
  await answered;
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  await expect(panel).toContainText('Chi nhánh Hà Nội');
  await expect(panel).not.toContainText('origin-1');
});

test('AC-COM-07-12: a failed load-more keeps entries and retries the same cursor', async ({
  page,
}) => {
  allow(page, 500);
  const cursors: (string | null)[] = [];
  const panel = await open(page, (route, cursor) => {
    cursors.push(cursor);
    if (!cursor) return route.fulfill(page1([event(1), event(2)], 'cursor-2'));
    if (cursors.length === 2) return route.fulfill(failure(500, 'INTERNAL', 'more-correlation'));
    return route.fulfill(page1([event(2), event(3), event(3)], null, 'get-3'));
  });
  await panel.getByRole('button', { name: 'Tải thêm' }).click();
  await expect(panel.getByTestId('activity-more-error')).toContainText('more-correlation');
  await expect(panel).not.toContainText('unsafe backend diagnostic');
  await expect(panel.getByRole('listitem')).toHaveCount(2);
  await panel.getByRole('button', { name: 'Thử tải thêm lại' }).click();
  await expect(panel.getByRole('listitem')).toHaveCount(3);
  await expect(panel.getByTestId('activity-more-error')).toHaveCount(0);
  await expect(panel.getByRole('button', { name: /Tải thêm/ })).toHaveCount(0);
  expect(cursors).toEqual([null, 'cursor-2', 'cursor-2']);
});

test('AC-COM-07-12: an invalid continuation restarts at the first page', async ({ page }) => {
  allow(page, 400);
  const cursors: (string | null)[] = [];
  const panel = await open(page, (route, cursor) => {
    cursors.push(cursor);
    if (cursor) return route.fulfill(failure(400, 'VALIDATION_ERROR', 'cursor-correlation'));
    return route.fulfill(page1([event(1)], cursors.length === 1 ? 'stale' : null));
  });
  await panel.getByRole('button', { name: 'Tải thêm' }).click();
  await expect(panel).toContainText('lịch sử đã được tải lại từ hoạt động mới nhất');
  await expect(panel.getByRole('listitem')).toHaveCount(1);
  expect(cursors).toEqual([null, 'stale', null]);
});

for (const [status, code, testId] of [
  [403, 'FORBIDDEN', 'activity-forbidden'],
  [404, 'BRANCH_NOT_FOUND', 'activity-not_found'],
] as const) {
  test(`AC-COM-07-12: ${status} while paging clears history and offers the branch list`, async ({
    page,
  }) => {
    allow(page, status);
    const panel = await open(page, (route, cursor) =>
      route.fulfill(
        cursor ? failure(status, code, `denied-${status}`) : page1([event(1)], 'cursor-2')
      )
    );
    await expect(panel.getByRole('listitem')).toHaveCount(1);
    await panel.getByRole('button', { name: 'Tải thêm' }).click();
    await expect(panel.getByTestId(testId)).toContainText(`denied-${status}`);
    await expect(panel.getByRole('listitem')).toHaveCount(0);
    await expect(panel).not.toContainText('origin-1');
    await expect(panel).not.toContainText('unsafe backend diagnostic');
    await panel.getByRole('button', { name: 'Quay lại danh sách chi nhánh' }).click();
    await expect(panel).toHaveCount(0);
  });
}

test('AC-COM-07-12: SESSION_INVALID clears the session before sign-in', async ({ page }) => {
  allow(page, 401);
  const panel = await open(page, (route) =>
    route.fulfill({
      status: 401,
      json: {
        success: false,
        error: {
          code: 'SESSION_INVALID',
          message: 'unsafe backend diagnostic',
          retryable: false,
          next_action: 'LOGIN',
        },
        meta: { correlation_id: 'session-correlation' },
      },
    })
  );
  await expect(panel.getByTestId('activity-session')).toBeVisible();
  await expect(panel).not.toContainText('unsafe backend diagnostic');
  await panel.getByRole('link', { name: 'Đăng nhập lại' }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

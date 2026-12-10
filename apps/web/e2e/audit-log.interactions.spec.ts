import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';
import {
  ACTOR,
  ORIGIN,
  TOKEN,
  auditHarness,
  applyAuditStyles,
  event,
  failure,
  hold,
  id,
  list,
} from './audit-log-fixtures';

// FEAT-ADM-03 Slice B (SCR-AUDIT-01). Stubbed transport only: these tests prove the screen lists,
// filters and pages GET /api/v1/audit-logs and shows every state. Tenant scope, authorization and
// cursor binding are covered by the A1 unit and Supertest suites.
const h = auditHarness();
const row = (page: import('@playwright/test').Page, n: number) =>
  page.getByTestId(`audit-row-${id(n)}`);

test('lists newest first, pages with Tải thêm and reloads from the first page', async ({
  page,
}) => {
  let auth = '';
  const newest = event(1, { occurred_at: '2026-12-01T17:00:00Z' });
  const priorDay = event(2, {
    occurred_at: '2026-12-01T16:59:59Z',
    entity_id: null,
    actor_user_id: null,
    action: 'future.action',
  });
  const older = event(3, { occurred_at: '2026-12-01T16:59:00Z', entity_type: 'auth/login' });
  h.handler = (route, q) => {
    auth = route.request().headers()['authorization'] ?? '';
    if (!q.cursor) return route.fulfill(list([newest, priorDay], 'c1'));
    return route.fulfill(list([priorDay, older], null, 'get-2'));
  };
  await h.open(page);
  await expect(row(page, 1)).toContainText('Tạm ngưng chi nhánh');
  expect(auth).toBe(`Bearer ${TOKEN}`);
  await expect(row(page, 1)).toContainText('Người dùng 7a2d2c2f…');
  await expect(row(page, 1)).not.toContainText(ACTOR);
  const day = (date: string) =>
    page
      .getByTestId('audit-table')
      .locator('tbody')
      .filter({
        has: page.getByRole('rowheader', { name: date, exact: true }),
      });
  const newestGroup = day('02/12/2026');
  const priorGroup = day('01/12/2026');
  await expect(newestGroup).toHaveCount(1);
  await expect(priorGroup).toHaveCount(1);
  await expect(newestGroup.getByTestId(`audit-row-${id(1)}`)).toBeVisible();
  await expect(priorGroup.getByTestId(`audit-row-${id(2)}`)).toBeVisible();
  await expect(row(page, 1)).toContainText('Chi nhánh');
  await expect(row(page, 1)).not.toContainText(event(1).entity_id!);
  await expect(row(page, 1)).toContainText('00:00:00');
  await expect(row(page, 2)).toContainText('Chưa có mã đối tượng');
  await expect(row(page, 2)).toContainText('Hệ thống hoặc không xác định');
  await expect(row(page, 2).getByText('future.action')).toHaveClass(/text-\(--text-muted\)/);
  await expect(page.getByTestId('audit-count')).toHaveText(
    'Đang hiển thị 2 sự kiện, còn sự kiện cũ hơn.'
  );
  await applyAuditStyles(page);
  await expect(row(page, 1)).toHaveCSS('display', 'table-row');
  await expect(page.locator('main').last()).toHaveCSS('padding-left', '24px');
  expect((await new AxeBuilder({ page }).include('main').analyze()).violations).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('main').last()).toHaveCSS('padding-left', '16px');
  await expect(row(page, 1)).toHaveCSS('display', 'grid');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const axe = await new AxeBuilder({ page }).include('main').analyze();
  expect(axe.violations).toEqual([]);

  await page.getByTestId('audit-load-more').click();
  await expect(row(page, 3)).toContainText('Phiên đăng nhập');
  await expect(priorGroup).toHaveCount(1);
  await expect(priorGroup.getByTestId(`audit-row-${id(2)}`)).toBeVisible();
  await expect(priorGroup.getByTestId(`audit-row-${id(3)}`)).toBeVisible();
  await expect(newestGroup.getByTestId(`audit-row-${id(1)}`)).toBeVisible();
  // The repeated event 2 is shown once; the final page hides the button.
  await expect(page.locator('[data-testid^="audit-row-"]')).toHaveCount(3);
  await expect(page.getByTestId('audit-load-more')).toHaveCount(0);
  await expect(page.getByText('get-2')).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật').click();
  await expect(page.getByText('get-2')).toBeVisible();

  await page.getByTestId('audit-refresh').click();
  await expect(page.getByTestId('audit-load-more')).toBeVisible();
  expect(h.queries).toEqual([{ limit: '25' }, { limit: '25', cursor: 'c1' }, { limit: '25' }]);
});

test('filters apply on submit, reject bad shapes locally and clear back to all', async ({
  page,
}) => {
  h.handler = (route, q) =>
    route.fulfill(q.action === 'NONE' ? list([], null) : list([event(1)], null));
  await h.open(page);
  await expect(row(page, 1)).toBeVisible();
  await page.getByLabel('Loại đối tượng').fill('auth//login');
  await page.getByTestId('audit-filter-apply').click();
  await expect(page.getByLabel('Loại đối tượng')).toHaveAttribute('aria-invalid', 'true');
  expect(h.queries).toHaveLength(1);

  await page.getByLabel('Loại đối tượng').fill(' Branch ');
  await page.getByLabel('Hành động').fill('carrier.connect.accepted');
  await page.getByLabel('Hành động').press('Enter');
  await expect.poll(() => h.queries.length).toBe(2);
  expect(h.queries[1]).toEqual({
    limit: '25',
    entity_type: 'Branch',
    action: 'carrier.connect.accepted',
  });
  await expect(page.getByRole('list', { name: 'Bộ lọc đang áp dụng' })).toContainText(
    'Chấp nhận kết nối hãng vận chuyển'
  );
  await expect(page.getByLabel('Loại đối tượng')).not.toHaveAttribute('aria-invalid', 'true');

  await page.getByLabel('Hành động').fill('NONE');
  await page.getByTestId('audit-filter-apply').click();
  await expect(page.getByTestId('audit-filtered-empty')).toBeVisible();
  await page.getByTestId('audit-filter-clear').click();
  await expect(row(page, 1)).toBeVisible();
  await expect(page.getByLabel('Hành động')).toHaveValue('');
  await expect(page.getByTestId('audit-filter-clear')).toBeDisabled();
  expect(h.queries.at(-1)).toEqual({ limit: '25' });
});

test('apply, clear, refresh and Enter do nothing while a page is pending', async ({ page }) => {
  const first = hold();
  h.handler = async (route) => {
    await first.gate;
    return route.fulfill(list([], null));
  };
  await h.open(page);
  await expect(page.getByTestId('audit-loading')).toBeVisible();
  await page.getByLabel('Hành động').fill('BRANCH_UPDATED');
  await page.getByLabel('Hành động').press('Enter');
  await expect(page.getByTestId('audit-filter-apply')).toBeDisabled();
  await expect(page.getByTestId('audit-filter-clear')).toBeDisabled();
  await expect(page.getByTestId('audit-refresh')).toBeDisabled();
  first.release();
  await expect(page.getByTestId('audit-empty')).toBeVisible();
  expect(h.queries).toEqual([{ limit: '25' }]);
});

test('an off-contract or failed first page shows the error with Thử lại', async ({ page }) => {
  h.allow(page, 503);
  let calls = 0;
  h.handler = (route) => {
    calls += 1;
    if (calls === 1)
      return route.fulfill(list([{ ...event(1), before: { status: 'ACTIVE' } }], null));
    if (calls === 2) return route.fulfill(failure(503, 'down-1'));
    return route.fulfill(list([event(1)], null));
  };
  await h.open(page);
  await expect(page.getByTestId('audit-error')).toBeVisible();
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('audit-error')).toContainText('down-1');
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(row(page, 1)).toBeVisible();
});

test('a failed Tải thêm keeps the rows; a refused cursor restarts from the newest', async ({
  page,
}) => {
  h.allow(page, 400, 502);
  let more = 0;
  h.handler = (route, q) => {
    if (!q.cursor) return route.fulfill(list([event(1)], 'c1'));
    more += 1;
    if (more === 1) return route.fulfill(failure(502, 'more-1'));
    return route.fulfill(failure(400, 'cursor-1', [{ field: 'cursor', code: 'INVALID_CURSOR' }]));
  };
  await h.open(page);
  await page.getByTestId('audit-load-more').click();
  await expect(page.getByTestId('audit-more-error')).toBeVisible();
  await expect(row(page, 1)).toBeVisible();
  await page.getByRole('button', { name: 'Thử tải thêm lại' }).click();
  await expect(page.getByText('nhật ký đã được tải lại từ sự kiện mới nhất')).toBeVisible();
  await expect(row(page, 1)).toBeVisible();
  expect(h.queries.map((q) => q.cursor ?? null)).toEqual([null, 'c1', 'c1', null]);
});

test('a filter the API refuses shows the filter alert, never server text', async ({ page }) => {
  h.allow(page, 400);
  h.handler = (route, q) =>
    route.fulfill(
      q.entity_type
        ? failure(400, 'bad-1', [{ field: 'entity_type', code: 'INVALID_FORMAT' }])
        : list([event(1)], null)
    );
  await h.open(page);
  await page.getByLabel('Loại đối tượng').fill('Branch');
  await page.getByTestId('audit-filter-apply').click();
  await expect(page.getByTestId('audit-invalid-filter')).toBeVisible();
  await expect(page.getByTestId('audit-invalid-filter')).toContainText('bad-1');
});

test('a 403 on Tải thêm locks the screen and hides the rows already shown', async ({ page }) => {
  h.allow(page, 403);
  h.handler = (route, q) =>
    route.fulfill(q.cursor ? failure(403, 'deny-1') : list([event(1)], 'c1'));
  await h.open(page);
  await expect(row(page, 1)).toBeVisible();
  await page.getByTestId('audit-load-more').click();
  await expect(page.getByTestId('audit-forbidden')).toBeVisible();
  await expect(row(page, 1)).toHaveCount(0);
  await expect(page.getByTestId('audit-filter-form')).toHaveCount(0);
  await page.getByRole('link', { name: 'Về bàn điều khiển' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  expect(h.queries).toHaveLength(2);
});

test('a 401 asks to sign in again and logs out before leaving', async ({ page }) => {
  h.allow(page, 401);
  h.handler = (route) => route.fulfill(failure(401, 'lapse-1'));
  await h.open(page);
  await expect(page.getByTestId('audit-session')).toBeVisible();
  await page.getByRole('link', { name: 'Đăng nhập lại' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('signed out: nothing is requested and the sign-in link is offered', async ({ page }) => {
  await page.evaluate(() => localStorage.removeItem('shipde_token'));
  await h.open(page);
  await expect(page.getByTestId('audit-signed-out')).toBeVisible();
  expect(h.queries).toEqual([]);
  await page.getByRole('link', { name: 'Đăng nhập' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
});

test('A2 entries show masked before → after and flag withheld changes', async ({ page }) => {
  const a2 = { before: null, after: null, protected_changes: false };
  h.handler = (route) =>
    route.fulfill(
      list(
        [
          event(1, {
            ...a2,
            entity_type: 'User',
            before: { status: 'ACTIVE', store_scopes: ['*'], custom_role_id: null },
            after: { status: 'DISABLED', store_scopes: [], is_default: false },
            protected_changes: true,
          }),
          event(2, a2),
          event(3, { ...a2, protected_changes: true }),
        ],
        null
      )
    );
  await h.open(page);
  const changes = page.getByTestId(`audit-changes-${id(1)}`);
  await expect(changes).toBeHidden();
  await row(page, 1).getByRole('button', { name: 'Xem thay đổi' }).click();
  await expect(changes).toContainText('Trạng tháiHoạt độngACTIVE →thành Vô hiệu hóaDISABLED');
  await expect(changes).toContainText('Phạm vi cửa hàngTất cả* →thành (danh sách trống)');
  await expect(changes).toContainText('Vai trò tùy chỉnh(trống) →thành —');
  await expect(changes).toContainText('Chi nhánh mặc định— →thành Khôngfalse');
  await expect(page.getByTestId(`audit-protected-${id(1)}`)).toHaveText('Một số thay đổi được ẩn');
  // Nothing disclosed and nothing withheld: no change block at all.
  await expect(row(page, 2)).toBeVisible();
  await expect(page.getByTestId(`audit-changes-${id(2)}`)).toHaveCount(0);
  await row(page, 1).getByRole('button', { name: 'Thu gọn' }).click();
  await expect(changes).toBeHidden();
  // Only withheld fields: the note alone.
  await row(page, 3).getByRole('button', { name: 'Xem thay đổi' }).click();
  await expect(page.getByTestId(`audit-protected-${id(3)}`)).toBeVisible();
  await expect(page.getByTestId(`audit-changes-${id(3)}`).locator('dl')).toHaveCount(0);
  const axe = await new AxeBuilder({ page }).include('main').analyze();
  expect(axe.violations).toEqual([]);
});

test('an A2 entry with an off-contract value is no answer', async ({ page }) => {
  h.handler = (route) =>
    route.fulfill(
      list(
        [event(1, { before: { status: 1 } as never, after: null, protected_changes: false })],
        null
      )
    );
  await h.open(page);
  await expect(page.getByTestId('audit-error')).toBeVisible();
  await expect(row(page, 1)).toHaveCount(0);
});

test('a time the screen cannot show is no answer, never a crash', async ({ page }) => {
  // Offset minute 60 passed a shape-only check and made Intl throw while rendering (D10.2).
  h.handler = (route) =>
    route.fulfill(list([event(1, { occurred_at: '2026-12-02T08:15:30+00:60' })], null));
  await h.open(page);
  await expect(page.getByTestId('audit-error')).toBeVisible();
  await expect(row(page, 1)).toHaveCount(0);
});

test('applying a filter drops the old page and cursor at once (D10.4, D10.5)', async ({ page }) => {
  const held = hold();
  h.handler = async (route, q) => {
    if (!q.entity_type) return route.fulfill(list([event(1)], 'old-cursor'));
    await held.gate;
    return route.fulfill(list([event(2)], null));
  };
  await h.open(page);
  await expect(page.getByTestId('audit-load-more')).toBeVisible();
  await page.getByLabel('Loại đối tượng').fill('Branch');
  await page.getByTestId('audit-filter-apply').click();
  await expect(page.getByTestId('audit-loading')).toBeVisible();
  await expect(row(page, 1)).toHaveCount(0);
  await expect(page.getByTestId('audit-load-more')).toHaveCount(0);
  for (const control of ['audit-filter-apply', 'audit-filter-clear', 'audit-refresh'])
    await expect(page.getByTestId(control)).toBeDisabled();
  await page.getByLabel('Loại đối tượng').press('Enter');
  held.release();
  await expect(row(page, 2)).toBeVisible();
  expect(h.queries).toEqual([{ limit: '25' }, { limit: '25', entity_type: 'Branch' }]);
});

test('an overlong filter is refused visibly, never truncated and sent', async ({ page }) => {
  await h.open(page);
  await expect(row(page, 1)).toBeVisible();
  const field = page.getByLabel('Loại đối tượng');
  await field.fill('B'.repeat(65));
  await expect(field).toHaveValue('B'.repeat(65));
  await page.getByTestId('audit-filter-apply').click();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await page.getByLabel('Hành động').fill('A'.repeat(129));
  await page.getByTestId('audit-filter-apply').click();
  await expect(page.getByLabel('Hành động')).toHaveAttribute('aria-invalid', 'true');
  expect(h.queries).toEqual([{ limit: '25' }]);
});

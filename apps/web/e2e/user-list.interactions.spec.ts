import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page, type Route } from '@playwright/test';
import {
  LIST,
  NEWER_TOKEN,
  ORIGIN,
  failure,
  hold,
  pageFor,
  reply,
  userId,
  userListHarness,
  type Query,
} from './user-list-fixtures';

// FEAT-COM-02 B4 (AC-COM-02-11 Users). Stubbed transport only: proves SCR-USR-01 drives
// GET /api/v1/users with explicit paging, canonical role/status/sort/search, clears bulk
// selections on view changes, reloads and clamps after writes, and handles stale/403/401/error.
const h = userListHarness();
const { open, status, allow } = h;

/** Takes over list GETs in-page to control status-line arrival order (superseded/status-line 403). */
const gateFetch = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    const pending: ((r: Response) => void)[] = [];
    const bodies: ReadableStreamDefaultController<Uint8Array>[] = [];
    const real = window.fetch.bind(window);
    w.__pending = pending;
    w.__bodies = bodies;
    w.__heldText = [];
    window.fetch = (input, init) =>
      String(input).includes('/api/v1/users?')
        ? new Promise<Response>((resolve) => pending.push(resolve))
        : real(input, init);
  });

const answerGated = (
  page: Page,
  index: number,
  statusCode: number,
  body: unknown,
  holdBody = false
) =>
  page.evaluate(
    ({ index, statusCode, body, holdBody }) => {
      const w = window as unknown as Record<string, unknown>;
      const text = new TextEncoder().encode(JSON.stringify(body));
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          if (holdBody) {
            (w.__bodies as unknown[]).push(controller);
            return;
          }
          controller.enqueue(text);
          controller.close();
        },
      });
      (w.__heldText as Uint8Array[]).push(text);
      const headers = { 'content-type': 'application/json' };
      (w.__pending as ((r: Response) => void)[])[index](
        new Response(stream, { status: statusCode, headers })
      );
    },
    { index, statusCode, body, holdBody }
  );

const releaseGatedBody = (page: Page) =>
  page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    const controller = (w.__bodies as ReadableStreamDefaultController<Uint8Array>[]).shift()!;
    controller.enqueue((w.__heldText as Uint8Array[]).at(-1)!);
    controller.close();
  });

const pendingGatedCount = (page: Page) =>
  page.evaluate(() => ((window as unknown as Record<string, unknown[]>).__pending ?? []).length);

test('pages server rows with explicit page/limit, server total, keyboard nav and canonical roles', async ({
  page,
}) => {
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 nhân sự');
  await expect(page.getByTestId('user-count')).toHaveText('45');
  expect(h.lists).toEqual([{ page: '1', limit: '20' }]);
  await expect(page.getByTestId(`user-row-${userId(1)}`)).toBeVisible();
  await expect(page.getByTestId(`edit-btn-${userId(1)}`)).toBeHidden();
  await page.getByTestId(`row-actions-${userId(1)}`).press('Enter');
  await expect(page.getByTestId(`edit-btn-${userId(1)}`)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId(`edit-btn-${userId(1)}`)).toBeHidden();
  await expect(page.getByTestId(`user-row-${userId(21)}`)).toHaveCount(0);
  await expect(page.getByTestId('users-page-prev')).toBeDisabled();

  // Reconciled canonical role filter: no legacy STORE_MANAGER option.
  const roleValues = await page
    .getByTestId('user-role-filter')
    .locator('option')
    .evaluateAll((opts) => opts.map((o) => (o as HTMLOptionElement).value));
  expect(roleValues).toEqual(['ALL', 'OWNER', 'OPS_CSKH', 'ACCOUNTANT', 'WAREHOUSE']);

  const axe = await new AxeBuilder({ page }).include('[data-testid="users-pager"]').analyze();
  expect(axe.violations).toEqual([]);

  await page.getByTestId('users-page-next').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 nhân sự');
  await expect(page.getByTestId(`user-row-${userId(21)}`)).toBeVisible();
  await page.getByTestId('users-page-next').focus();
  await page.keyboard.press('Enter');
  await expect(status(page)).toHaveText('Trang 3/3 · 45 nhân sự');
  await expect(page.getByTestId(`user-row-${userId(45)}`)).toBeVisible();
  await expect(page.getByTestId('users-page-next')).toBeDisabled();
  await page.getByTestId('users-page-prev').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 nhân sự');
  await expect(page.getByTestId('user-count')).toHaveText('45');
  expect(h.lists.map((q) => q.page)).toEqual(['1', '2', '3', '2']);
});

test('staff and invitation sub-tabs are WAI-ARIA tabs with arrow-key navigation', async ({
  page,
}) => {
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 nhân sự');
  const tablist = page.getByRole('tablist', { name: 'Nhân viên và lời mời' });
  const members = tablist.getByRole('tab', { name: /^Nhân viên/ });
  const invites = tablist.getByRole('tab', { name: /^Lời mời/ });
  await expect(members).toHaveAttribute('aria-selected', 'true');
  await expect(members).toHaveAttribute('tabindex', '0');
  await expect(invites).toHaveAttribute('aria-selected', 'false');
  await expect(invites).toHaveAttribute('tabindex', '-1');
  await expect(page.getByRole('tabpanel', { name: /^Nhân viên/ })).toBeVisible();

  await members.focus();
  await page.keyboard.press('ArrowRight');
  await expect(invites).toBeFocused();
  await expect(invites).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel', { name: /^Lời mời/ })).toBeVisible();
  await page.keyboard.press('ArrowLeft');
  await expect(members).toBeFocused();
  await expect(members).toHaveAttribute('aria-selected', 'true');
  const axe = await new AxeBuilder({ page }).include('[role="tablist"]').analyze();
  expect(axe.violations).toEqual([]);
});

test('role, status, sort, page size and search send canonical params from page 1 and clear bulk selection', async ({
  page,
}) => {
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 45 nhân sự');
  await page.getByTestId('users-page-next').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 45 nhân sự');

  // Select a user on page 2, then verify filter change clears bulk selection and resets to page 1.
  await page.getByTestId(`bulk-select-${userId(21)}`).check();
  await expect(page.getByTestId('bulk-count')).toContainText('1');

  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 3, { role: 'OPS_CSKH' }));
  await page.getByTestId('user-role-filter').selectOption('OPS_CSKH');
  await expect(status(page)).toHaveText('Trang 1/1 · 3 nhân sự');
  await expect(page.getByTestId('bulk-count')).toContainText('0');

  await page.getByTestId('user-status-PENDING_VERIFICATION').click();
  await expect(page.getByTestId('user-status-PENDING_VERIFICATION')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await page.getByTestId('users-sort').selectOption('-full_name');
  await expect(page.getByTestId('users-sort')).toBeEnabled();
  await page.getByTestId('users-page-size').selectOption('50');
  await expect(page.getByTestId('users-page-size')).toBeEnabled();

  // Event audit 08/12: "Tìm" with an empty query explains itself and sends nothing.
  await page.getByTestId('user-search-input').fill('   ');
  await page.getByTestId('user-search-submit').click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Nhập tên, email hoặc số điện thoại để tìm.' })
  ).toBeVisible();
  await expect(page.getByTestId('user-search-input')).toHaveAccessibleDescription(
    'Nhập tên, email hoặc số điện thoại để tìm.'
  );
  await page.getByTestId('user-search-clear').click();
  await expect(page.getByTestId('user-search-hint')).toBeEmpty();
  expect(h.lists).toHaveLength(6);

  // Over-limit search (>100 code points) fails closed on the client without issuing a request.
  await page.getByTestId('user-search-input').fill('a'.repeat(101));
  await page.getByTestId('user-search-submit').click();
  await expect(page.getByTestId('user-search-error')).toContainText('100 ký tự');
  await expect(page.getByTestId('user-search-input')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByTestId('user-search-input')).toHaveAccessibleDescription(/100 ký tự/);
  await expect(page.getByTestId('user-search-hint')).toBeEmpty();
  expect(h.lists).toHaveLength(6);

  // Valid trimmed search sends search param and clears the validation hint.
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 0));
  await page.getByTestId('user-search-input').fill('  Hoa  ');
  await expect(page.getByTestId('staff-chip-search')).toHaveCount(0);
  await page.getByTestId('user-search-input').press('Enter');
  await expect(page.getByTestId('staff-chip-search')).toContainText('Hoa');
  await expect(page.getByTestId('users-pager')).toHaveCount(0);
  await expect(page.getByTestId('users-empty-state')).toBeVisible();
  await expect(page.getByTestId('users-clear-filters')).toBeVisible();

  await page.getByTestId('user-search-input').fill('   ');
  await page.getByTestId('user-search-submit').click();
  await expect
    .poll(() => h.lists.at(-1))
    .toEqual({
      page: '1',
      limit: '50',
      sort: '-full_name',
      role: 'OPS_CSKH',
      status: 'PENDING_VERIFICATION',
    });
  await expect(page.getByTestId('user-search-hint')).toBeEmpty();

  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 45));
  await page.getByTestId('users-clear-filters').click();
  await expect(status(page)).toHaveText('Trang 1/1 · 45 nhân sự');

  expect(h.lists.slice(2)).toEqual([
    { page: '1', limit: '20', role: 'OPS_CSKH' },
    { page: '1', limit: '20', role: 'OPS_CSKH', status: 'PENDING_VERIFICATION' },
    {
      page: '1',
      limit: '20',
      sort: '-full_name',
      role: 'OPS_CSKH',
      status: 'PENDING_VERIFICATION',
    },
    {
      page: '1',
      limit: '50',
      sort: '-full_name',
      role: 'OPS_CSKH',
      status: 'PENDING_VERIFICATION',
    },
    {
      page: '1',
      limit: '50',
      sort: '-full_name',
      role: 'OPS_CSKH',
      status: 'PENDING_VERIFICATION',
      search: 'Hoa',
    },
    {
      page: '1',
      limit: '50',
      sort: '-full_name',
      role: 'OPS_CSKH',
      status: 'PENDING_VERIFICATION',
    },
    { page: '1', limit: '50', sort: '-full_name' },
  ]);
});

test('manager assigns and clears a custom role, with recoverable grant refusals', async ({
  page,
}) => {
  const id = '40000000-0000-4000-8000-000000000001';
  const name = 'Điều phối giao hàng';
  const target = userId(2);
  let assigned: string | null = null;
  let carrierScopes: string[] = [];
  await page.route(ORIGIN + '/api/v1/roles', (route) => {
    expect(route.request().headers().authorization).toMatch(/^Bearer /);
    return reply(route, 200, {
      data: {
        can_manage_roles: true,
        roles: [
          {
            id: userId(3),
            name: 'Chủ shop',
            code: 'OWNER',
            is_system: true,
            permissions: [{ code: 'iam:manage_users' }],
          },
          { id, name, code: null, is_system: false, permissions: [] },
        ],
      },
    });
  });
  h.listHandler = (route, q) => {
    const body = pageFor(q, 2);
    Object.assign(body.data[1], {
      custom_role_id: assigned,
      custom_role: assigned ? { id: assigned, name } : null,
      carrier_account_scopes: carrierScopes,
    });
    return reply(route, 200, body);
  };
  const refusals = ['PRIVILEGE_ESCALATION_DENIED', 'MFA_FRESH_AUTH_REQUIRED'];
  h.writeHandler = (route) => {
    expect(route.request().method()).toBe('PATCH');
    expect(new URL(route.request().url()).pathname).toBe(LIST + '/' + target);
    const body = route.request().postDataJSON();
    expect(body).not.toHaveProperty('role');
    expect(body).not.toHaveProperty('store_scopes');
    expect(body).not.toHaveProperty('warehouse_scopes');
    if (assigned === null) {
      expect(body.carrier_account_scopes).toEqual(['*']);
    } else {
      expect(body).not.toHaveProperty('carrier_account_scopes');
    }
    expect(body.custom_role_id).toBe(assigned ? null : id);
    const code = refusals.shift();
    if (code) return reply(route, 403, failure(code));
    assigned = body.custom_role_id;
    carrierScopes = body.carrier_account_scopes ?? carrierScopes;
    return reply(route, 200, {
      data: {
        ...pageFor({}, 2).data[1],
        custom_role_id: assigned,
        carrier_account_scopes: carrierScopes,
      },
    });
  };
  allow(page, 403);
  await open(page);
  const edit = page.getByTestId('edit-btn-' + target);
  const select = page.getByRole('combobox', { name: 'Vai trò tùy chỉnh', exact: true });
  const save = page.getByTestId('save-scopes-submit-btn');
  await page.getByTestId('row-actions-' + target).click();
  await edit.click();
  await expect(select.locator('option')).toHaveText(['Không dùng vai trò tùy chỉnh', name]);
  await expect(select).toHaveValue('');
  await select.selectOption(id);
  await page.getByTestId('carrier-scope-wildcard').check();
  for (const message of ['vượt quá quyền', 'xác thực lại bằng MFA']) {
    await save.click();
    await expect(page.getByTestId('scope-save-error')).toContainText(message);
    await expect(select).toHaveValue(id);
    await expect(page.getByTestId('carrier-scope-wildcard')).toBeChecked();
  }
  await save.click();
  const row = page.getByTestId('user-row-' + target);
  await expect(row).toContainText(name);
  await page.getByTestId('row-actions-' + target).click();
  await edit.click();
  await expect(select).toHaveValue(id);
  await select.selectOption('');
  await save.click();
  await expect(page.getByTestId('scope-edit-modal')).toHaveCount(0);
  await expect(row).not.toContainText(name);
  await expect(row).toContainText('CSKH / Vận hành');
});

test('a role list failure preserves the current role, and read-only access hides the picker', async ({
  page,
}) => {
  const id = '40000000-0000-4000-8000-000000000001';
  const name = 'Điều phối giao hàng';
  h.listHandler = (route, q) => {
    const body = pageFor(q, 2);
    Object.assign(body.data[1], { custom_role_id: id, custom_role: { id, name } });
    return reply(route, 200, body);
  };
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/1 · 2 nhân sự');
  allow(page, 503);
  await page.route(ORIGIN + '/api/v1/roles', (route) =>
    reply(route, 503, failure('SERVICE_UNAVAILABLE'))
  );
  await page.getByTestId('row-actions-' + userId(2)).click();
  await page.getByTestId('edit-btn-' + userId(2)).click();
  const dialog = page.getByTestId('scope-edit-modal');
  await expect(dialog).toContainText('Vai trò tùy chỉnh hiện tại: ' + name);
  const retry = dialog.getByRole('button', { name: 'Tải lại vai trò' });
  await expect(retry).toBeVisible();
  await page.route(ORIGIN + '/api/v1/roles', (route) =>
    reply(route, 200, {
      data: { can_manage_roles: false, roles: [{ id, name, is_system: false }] },
    })
  );
  await retry.click();
  await expect(dialog.getByRole('status')).toHaveCount(0);
  await expect(dialog.getByRole('combobox', { name: 'Vai trò tùy chỉnh' })).toHaveCount(0);
  await expect(dialog).toContainText('Vai trò tùy chỉnh hiện tại: ' + name);
  expect(h.writes).toEqual([]);
});

test('post-write reloads keep current view, clamp emptied last page, and clear bulk selection on paging', async ({
  page,
}) => {
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 41));
  await open(page);
  await expect(status(page)).toHaveText('Trang 1/3 · 41 nhân sự');

  // Filter + navigate to page 2; verify selection clears when stepping pages.
  await page.getByTestId('user-status-ACTIVE').click();
  await expect(status(page)).toHaveText('Trang 1/3 · 41 nhân sự');
  await page.getByTestId(`bulk-select-${userId(2)}`).check();
  await expect(page.getByTestId('bulk-count')).toContainText('1');
  await page.getByTestId('users-page-next').click();
  await expect(status(page)).toHaveText('Trang 2/3 · 41 nhân sự');
  await expect(page.getByTestId('bulk-count')).toContainText('0');

  // Edit user on page 2: verify no legacy STORE_MANAGER role option, reload preserves page 2 + status=ACTIVE.
  await page.getByTestId('row-actions-' + userId(22)).click();
  await page.getByTestId(`edit-btn-${userId(22)}`).click();
  const editRoleValues = await page
    .getByTestId('edit-role-select')
    .locator('option')
    .evaluateAll((opts) => opts.map((o) => (o as HTMLOptionElement).value));
  expect(editRoleValues).toEqual(['OWNER', 'OPS_CSKH', 'ACCOUNTANT', 'WAREHOUSE']);
  await page.getByTestId('save-scopes-submit-btn').click();
  await expect(page.getByTestId('scope-edit-modal')).toHaveCount(0);
  await expect.poll(() => h.lists.length).toBe(4);
  expect(h.lists[3]).toEqual({ page: '2', limit: '20', status: 'ACTIVE' });

  // Bulk suspend on page 2 reloads page 2 preserving status=ACTIVE.
  await page.getByTestId(`bulk-select-${userId(22)}`).check();
  await page.getByTestId('bulk-deactivate').click();
  await page.getByTestId('bulk-reason').fill('Tạm dừng kiểm tra');
  await page.getByTestId('bulk-submit').click();
  await expect(page.getByTestId('bulk-result')).toContainText('1 thành công, 0 lỗi.');
  await expect.poll(() => h.lists.length).toBe(5);
  expect(h.lists[4]).toEqual({ page: '2', limit: '20', status: 'ACTIVE' });
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();

  // Move to page 3 (sole remaining item), suspend it -> emptied page 3 clamps to page 2 (total 40).
  await page.getByTestId('users-page-next').click();
  await expect(status(page)).toHaveText('Trang 3/3 · 41 nhân sự');
  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 40));
  await page.getByTestId('row-actions-' + userId(41)).click();
  await page.getByTestId(`suspend-btn-${userId(41)}`).click();
  await page.getByTestId('suspend-reason-input').fill('Nghỉ phép');
  await page.getByTestId('confirm-suspend-btn').click();
  await expect(status(page)).toHaveText('Trang 2/2 · 40 nhân sự');
  await expect(page.getByTestId(`user-row-${userId(21)}`)).toBeVisible();
  expect(h.lists.slice(5).map((q) => q.page)).toEqual(['3', '3', '2']);
  expect(h.writes.some((w) => w.startsWith(`POST ${LIST}/${userId(41)}/suspend`))).toBe(true);
});

test('stale answers drop, malformed/503 answers recover, and failed post-write reload keeps saved notice', async ({
  page,
}) => {
  allow(page, 503);
  const held = hold();
  h.listHandler = (route) => held.handler(route);
  await open(page);
  await expect(page.getByTestId('users-loading-skeleton')).toBeVisible();
  await expect.poll(() => held.count()).toBe(1);
  await page.getByTestId('user-role-filter').selectOption('WAREHOUSE');
  await expect.poll(() => held.count()).toBe(2);
  held.release(1, (route) => reply(route, 200, pageFor({ page: '1', limit: '20' }, 2)));
  await expect(status(page)).toHaveText('Trang 1/1 · 2 nhân sự');
  held.release(0, (route) =>
    reply(route, 200, pageFor({ page: '1', limit: '20' }, 45)).catch(() => undefined)
  );
  await expect(status(page)).toHaveText('Trang 1/1 · 2 nhân sự');
  await expect(page.getByTestId(`user-row-${userId(3)}`)).toHaveCount(0);

  // Malformed response (contradictory row count) and 503 surface error without server text, then recover.
  const answers: ((route: Route, q: Query) => Promise<void>)[] = [
    (route, q) => reply(route, 200, { ...pageFor(q, 21), data: [] }),
    (route) => reply(route, 503, failure('SERVICE_UNAVAILABLE')),
    (route, q) => reply(route, 200, pageFor(q, 45)),
  ];
  h.listHandler = (route, q) => answers.shift()!(route, q);
  await page.getByTestId('user-refresh-btn').click();
  const error = page.getByTestId('users-error-banner');
  await expect(error).toContainText('Không tải được danh sách người dùng');
  await expect(error).toContainText('không bị thay đổi');
  await page.getByTestId('users-retry-button').click();
  await expect(error).toContainText('corr-SERVICE_UNAVAILABLE');
  await page.getByTestId('users-retry-button').click();
  await expect(status(page)).toHaveText('Trang 1/3 · 45 nhân sự');

  // Failed refresh after a committed write preserves the saved-change notice and recovers on retry.
  h.listHandler = (route) => reply(route, 503, failure('SERVICE_UNAVAILABLE'));
  await page.getByTestId('row-actions-' + userId(2)).click();
  await page.getByTestId(`suspend-btn-${userId(2)}`).click();
  await page.getByTestId('suspend-reason-input').fill('Kiểm tra sau lưu');
  await page.getByTestId('confirm-suspend-btn').click();
  await expect(page.getByTestId('users-list-saved')).toHaveText('Thay đổi người dùng đã được lưu.');
  await expect(error).not.toContainText('không bị thay đổi');
  await expect(page.getByTestId('users-retry-button')).toHaveText('Tải lại danh sách');

  h.listHandler = (route, q) => reply(route, 200, pageFor(q, 45));
  await page.getByTestId('users-retry-button').click();
  await expect(status(page)).toHaveText('Trang 1/3 · 45 nhân sự');
});

test('403 locks on status line and closes edit modal; superseded 403 drops; 401 distinguishes switched session', async ({
  page,
}) => {
  allow(page, 403, 401);

  // 1. Superseded 403 does not lock the newer request.
  await gateFetch(page);
  await open(page);
  await expect.poll(() => pendingGatedCount(page)).toBe(1);
  await page.getByTestId('user-role-filter').selectOption('ACCOUNTANT');
  await expect.poll(() => pendingGatedCount(page)).toBe(2);
  await answerGated(page, 0, 403, failure('FORBIDDEN'));
  await answerGated(page, 1, 200, pageFor({ page: '1', limit: '20' }, 3, { role: 'ACCOUNTANT' }));
  await expect(status(page)).toHaveText('Trang 1/1 · 3 nhân sự');
  await expect(page.getByTestId('users-list-forbidden')).toHaveCount(0);

  // 2. Current 403 locks on the status line (before body), closes open edit modal, and hides pager/bulk.
  await page.getByTestId('row-actions-' + userId(2)).click();
  await page.getByTestId(`edit-btn-${userId(2)}`).click();
  await expect(page.getByTestId('scope-edit-modal')).toBeVisible();
  await page.getByTestId('user-refresh-btn').click();
  await expect.poll(() => pendingGatedCount(page)).toBe(3);
  await answerGated(page, 2, 403, failure('FORBIDDEN_PERMISSION_REQUIRED'), true);
  await expect(page.getByTestId('users-list-forbidden')).toBeVisible();
  await expect(page.getByTestId('scope-edit-modal')).toHaveCount(0);
  await expect(page.getByTestId('users-pager')).toHaveCount(0);
  await expect(page.getByTestId('bulk-bar')).toHaveCount(0);
  await releaseGatedBody(page);
  await expect(page.getByTestId('users-list-forbidden')).toContainText(
    'corr-FORBIDDEN_PERMISSION_REQUIRED'
  );
  expect(await pendingGatedCount(page)).toBe(3);

  // 3. Reload cleanly to verify 401 switched-session keeps newer token, and expired 401 signs out.
  await page.reload();
  await page.evaluate((newer) => localStorage.setItem('shipde_token', newer), NEWER_TOKEN);
  // First simulate switched session: page mounted with TOKEN, then another tab wrote NEWER_TOKEN before 401 lands.
  await page.evaluate(() => {
    localStorage.setItem('shipde_token', `e30.${btoa(JSON.stringify({ exp: 4102444800 }))}.x`);
  });
  h.listHandler = async (route) => {
    await page.evaluate((newer) => localStorage.setItem('shipde_token', newer), NEWER_TOKEN);
    return reply(route, 401, '');
  };
  await open(page);
  await expect(page.getByTestId('users-error-banner')).toContainText(
    'Tài khoản đã thay đổi ở tab khác'
  );
  await expect(page.getByTestId('users-list-reload-page')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe(NEWER_TOKEN);

  // Regular expired 401 signs out and offers login link to `/`.
  await page.reload();
  h.listHandler = (route) => reply(route, 401, '');
  await open(page);
  await expect(page.getByTestId('users-error-banner')).toContainText('Phiên đăng nhập đã hết hạn');
  await page.getByTestId('users-list-sign-in').click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('staff scope options load from the shop directory and restore the selection after wildcard', async ({
  page,
}) => {
  await open(page);
  const branchId = '40000000-0000-4000-8000-000000000001';
  const merchantId = '40000000-0000-4000-8000-000000000002';
  await page.route(ORIGIN + '/api/v1/branches?*', (route) => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get('status')).toBe('ACTIVE');
    expect(route.request().headers().authorization).toMatch(/^Bearer /);
    return reply(route, 200, {
      success: true,
      data: {
        can_edit: true,
        branches: [
          {
            id: branchId,
            merchant_id: merchantId,
            code: 'BR-TEST',
            name: 'Chi nhánh kiểm thử',
            address: null,
            phone: null,
            is_default: false,
            status: 'ACTIVE',
            created_at: '2026-12-01T08:00:00Z',
            updated_at: '2026-12-01T08:00:00Z',
          },
        ],
      },
      meta: { page: 1, limit: 100, total: 1, correlation_id: 'scope-branches' },
    });
  });
  await page.route(ORIGIN + '/api/v1/warehouses?*', (route) => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get('status')).toBe('active');
    return reply(route, 200, {
      success: true,
      data: [],
      meta: { page: 1, limit: 100, total: 0, correlation_id: 'scope-warehouses' },
    });
  });

  await page.getByTestId('row-actions-' + userId(2)).click();

  await page.getByTestId('edit-scopes-btn-' + userId(2)).click();
  const branch = page.getByRole('checkbox', { name: 'Chi nhánh kiểm thử (BR-TEST)' });
  await expect(branch).toBeVisible();
  await branch.check();
  await expect(branch).toBeChecked();
  await expect(page.getByText('Không có kho để cấp quyền.')).toBeVisible();
  await expect(page.getByText('Kho Vận Tân Bình (HCM)', { exact: true })).toHaveCount(0);
  const allBranches = page.getByTestId('store-scope-wildcard');
  await allBranches.check();
  await expect(branch).toHaveCount(0);
  await allBranches.uncheck();
  await expect(branch).toBeChecked();
});

for (const grants of [['BR-GRANTED'], ['*']]) {
  test(`delegated manager can grant ${grants[0]} without directory access`, async ({ page }) => {
    const customRoleId = '40000000-0000-4000-8000-000000000099';
    h.listHandler = (route, query) => {
      const body = pageFor(query, 2);
      body.data[1].store_scopes = [];
      body.data[1].warehouse_scopes = [];
      return reply(route, 200, body);
    };
    await page.evaluate(() => {
      const user = JSON.parse(localStorage.getItem('shipde_user')!);
      localStorage.setItem('shipde_user', JSON.stringify({ ...user, role: 'OPS_CSKH' }));
    });
    await page.route(ORIGIN + '/api/v1/me', (route) =>
      reply(route, 200, {
        data: { role: 'OPS_CSKH', custom_role_id: customRoleId, store_scopes: grants },
      })
    );
    await page.route(ORIGIN + '/api/v1/roles', (route) =>
      reply(route, 200, {
        data: {
          roles: [
            {
              id: customRoleId,
              code: null,
              is_system: false,
              permissions: [{ code: 'iam:manage_users' }],
            },
          ],
        },
      })
    );
    allow(page, 403);
    await page.route(ORIGIN + '/api/v1/branches?*', (route) =>
      reply(route, 403, { error: { code: 'FORBIDDEN' } })
    );
    await open(page);
    await page.getByTestId('row-actions-' + userId(2)).click();
    await page.getByTestId('edit-scopes-btn-' + userId(2)).click();
    const allBranches = page.getByTestId('store-scope-wildcard');
    if (grants[0] === '*') {
      await allBranches.check();
    } else {
      await expect(allBranches).toBeDisabled();
      await page.getByRole('checkbox', { name: 'BR-GRANTED', exact: true }).check();
      await expect(page.getByRole('checkbox', { name: 'store_01', exact: true })).toHaveCount(0);
    }
    await page.getByTestId('save-scopes-submit-btn').click();
    await expect(page.getByTestId('scope-edit-modal')).toHaveCount(0);
    const body = h.writes.find((write) =>
      write.startsWith('PATCH ' + LIST + '/' + userId(2) + '/scopes ')
    );
    expect(JSON.parse(body!.slice(body!.indexOf('{'))).store_scopes).toEqual(grants);
  });
}

import { test, expect, type Page } from '@playwright/test';
import {
  BULK,
  HOA,
  MINH,
  ORIGIN,
  answer,
  bundleScript,
  installStubs,
  minh,
  reply,
  start,
  type Harness,
} from './user-bulk-status-fixtures';

// FEAT-COM-03 B1 round-1 review: session lifetime, sign-out, focus return, item codes and the
// list gate. Stubbed transport only, like user-bulk-status.interactions.spec.ts.
let script: string;
let h: Harness;
test.beforeAll(async () => {
  script = await bundleScript();
});
test.beforeEach(async ({ page }) => {
  h = await installStubs(page);
});
test.afterEach(() => {
  expect(h.problems).toEqual([]);
});

async function suspendHoaAndMinh(page: Page) {
  await page.getByTestId(`bulk-select-${HOA}`).check();
  await page.getByTestId(`bulk-select-${MINH}`).check();
  await page.getByTestId('bulk-deactivate').click();
  await page.getByTestId('bulk-reason').fill('Nghỉ việc');
  await page.getByTestId('bulk-submit').click();
}
/** Leaves the users list and comes back, as switching settings sections does. */
async function leaveAndReturn(page: Page) {
  await page.getByTestId('toggle-list').click();
  await expect(page.getByTestId(`user-row-${HOA}`)).toHaveCount(0);
  const loaded = page.waitForResponse(`${ORIGIN}/api/v1/roles`);
  await page.getByTestId('toggle-list').click();
  await expect(page.getByTestId(`user-row-${HOA}`)).toBeVisible();
  await loaded;
}
const settle = (page: Page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 50))));

test('a 403 lock survives leaving and reopening the users list', async ({ page }) => {
  h.allowed.push(`403 ${BULK}`);
  h.bulk = (route) => reply(route, 403, 'not json', { 'x-correlation-id': 'corr-403' });
  await start(page, script);
  await suspendHoaAndMinh(page);
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await leaveAndReturn(page);
  await settle(page);
  await expect(page.getByTestId('bulk-locked')).toContainText('corr-403');
  await expect(page.getByTestId(`bulk-select-${HOA}`)).toHaveCount(0);
});

test('an unknown outcome keeps its Idempotency-Key after leaving the list', async ({ page }) => {
  const answers = [
    (route: Parameters<Harness['bulk']>[0]) => route.abort('connectionreset'),
    (route: Parameters<Harness['bulk']>[0]) =>
      reply(
        route,
        200,
        answer('deactivate', [
          [HOA, true],
          [minh, true],
        ])
      ),
  ];
  h.bulk = (route) => answers.shift()!(route);
  await start(page, script);
  await suspendHoaAndMinh(page);
  await expect(page.getByTestId('bulk-uncertain')).toBeVisible();
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await leaveAndReturn(page);
  await page.getByRole('button', { name: 'Xem yêu cầu chưa rõ kết quả' }).click();
  await page.getByRole('button', { name: 'Gửi lại đúng yêu cầu này' }).click();
  await expect(page.getByTestId('bulk-result')).toContainText('2 thành công, 0 lỗi.');
  expect(h.sent).toHaveLength(2);
  expect(h.sent[1]).toEqual(h.sent[0]);
});

test('a 401 while resolving permissions signs the admin out', async ({ page }) => {
  h.allowed.push('401 /api/v1/me');
  h.me = (route) => reply(route, 401, '');
  await page.addScriptTag({ content: script });
  await expect.poll(() => page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  await expect(page.getByTestId('bulk-bar')).toHaveCount(0);
});

test('an unexpected item code such as __proto__ gets the generic line', async ({ page }) => {
  h.bulk = (route) =>
    reply(
      route,
      200,
      answer('deactivate', [
        [HOA, true],
        [minh, false, '__proto__'],
      ])
    );
  await start(page, script);
  await suspendHoaAndMinh(page);
  const failed = page.getByTestId(`bulk-item-${minh}`);
  await expect(failed).toContainText('Không xử lý được người dùng này.');
  await expect(failed.locator('code')).toHaveCount(0);
});

test('closing the dialog returns focus to the bar when the opener is disabled or gone', async ({
  page,
}) => {
  h.allowed.push(`403 ${BULK}`);
  await start(page, script);
  h.bulk = (route) =>
    reply(
      route,
      200,
      answer('deactivate', [
        [HOA, true],
        [minh, true],
      ])
    );
  await suspendHoaAndMinh(page);
  await expect(page.getByTestId('bulk-result')).toContainText('2 thành công, 0 lỗi.');
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await expect(page.locator('dialog[open], [role="dialog"]')).toHaveCount(0);
  await expect(page.getByTestId('bulk-deactivate')).toBeDisabled();
  await expect(page.getByTestId('bulk-count')).toBeFocused();
  h.bulk = (route) => reply(route, 403, 'not json', { 'x-correlation-id': 'corr-403' });
  await suspendHoaAndMinh(page);
  await expect(page.getByTestId('bulk-error')).toContainText('(403)');
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await expect(page.getByTestId('bulk-locked')).toBeFocused();
});

test('bulk controls stay hidden where the users list itself is not shown', async ({ page }) => {
  const role = 'f0000000-0000-4000-8000-00000000000f';
  await page.evaluate(() =>
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'x', role: 'ACCOUNTANT' }))
  );
  h.me = (route) => reply(route, 200, { data: { role: 'ACCOUNTANT', custom_role_id: role } });
  h.roles = (route) =>
    reply(route, 200, {
      data: {
        roles: [
          { id: role, code: null, is_system: false, permissions: [{ code: 'iam:manage_users' }] },
        ],
      },
    });
  const loaded = page.waitForResponse(`${ORIGIN}/api/v1/roles`);
  await page.addScriptTag({ content: script });
  await expect(page.getByTestId('users-forbidden-state')).toBeVisible();
  await loaded;
  await settle(page);
  await expect(page.getByTestId('bulk-bar')).toHaveCount(0);
  await expect(page.getByTestId('bulk-locked')).toHaveCount(0);
});

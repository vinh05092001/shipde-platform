import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page, type Route } from '@playwright/test';
import {
  BULK,
  HOA,
  MINH,
  SERVER_TEXT,
  answer,
  bundleScript,
  failure,
  hold,
  installStubs,
  minh,
  reply,
  roles,
  start,
  type Harness,
} from './user-bulk-status-fixtures';

// FEAT-COM-03 B1. Stubbed transport only: these tests prove how SCR-USR-01 uses the bulk-actions
// contract. Scope, locking, replay and audit are covered by the API Supertests.
let script: string;
let h: Harness;
test.beforeAll(async () => {
  script = await bundleScript();
});
test.beforeEach(async ({ page }) => {
  h = await installStubs(page);
});
test.afterEach(async ({ page }) => {
  expect(h.problems).toEqual([]);
  await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
});

const both = (extra?: Record<string, unknown>) =>
  answer(
    'deactivate',
    [
      [HOA, true],
      [minh, true],
    ],
    extra
  );
async function suspendHoaAndMinh(page: Page) {
  await page.getByTestId(`bulk-select-${HOA}`).check();
  await page.getByTestId(`bulk-select-${MINH}`).check();
  await page.getByTestId('bulk-deactivate').click();
  await page.getByTestId('bulk-reason').fill('  Nghỉ việc  ');
  await page.getByTestId('bulk-submit').click();
}

test('without iam:manage_users there is no selection and no bulk bar', async ({ page }) => {
  h.roles = roles(['iam:view_users']);
  await start(page, script);
  await page.getByTestId(`row-actions-${HOA}`).click();
  await expect(page.getByTestId(`mfa-reset-btn-${HOA}`)).toBeVisible();
  await expect(page.getByTestId('bulk-bar')).toHaveCount(0);
  await expect(page.getByTestId(`bulk-select-${HOA}`)).toHaveCount(0);
});

test('a 403 while resolving permissions locks bulk actions', async ({ page }) => {
  h.allowed.push('403 /api/v1/roles');
  h.roles = (route) => reply(route, 403, 'not json');
  await start(page, script);
  await expect(page.getByTestId('bulk-locked')).toContainText('(403)');
  await expect(page.getByTestId(`bulk-select-${HOA}`)).toHaveCount(0);
});

test('select, confirm and suspend once; a partial failure retries only the failed user', async ({
  page,
}) => {
  await start(page, script);
  const count = page.getByTestId('bulk-count');
  await expect(count).toContainText('0');
  await expect(page.getByTestId('bulk-bar')).toHaveCount(0);
  await page.getByTestId('bulk-select-all').check();
  await expect(count).toContainText('3');
  await page.getByRole('button', { name: 'Bỏ chọn' }).click();
  await expect(count).toContainText('0');
  await page.getByTestId(`bulk-select-${HOA}`).check();
  await page.getByTestId(`bulk-select-${MINH}`).check();
  await expect(count).toContainText('2');
  await page.getByTestId('bulk-deactivate').click();
  await expect(page.getByTestId('bulk-warning')).toContainText('đăng xuất khỏi mọi phiên');
  const axe = await new AxeBuilder({ page }).include('dialog[open], [role="dialog"]').analyze();
  expect(axe.violations).toEqual([]);
  await page.getByTestId('bulk-submit').click();
  await expect(page.getByText('Hãy nhập lý do tạm dừng.')).toBeVisible();
  expect(h.sent).toHaveLength(0);
  await page.getByTestId('bulk-reason').fill('  Nghỉ việc  ');
  const release = hold(h);
  await page.getByTestId('bulk-submit').click();
  await expect(page.getByTestId('bulk-progress')).toContainText('Đang xử lý 2 người dùng');
  await expect(page.getByTestId('bulk-reason')).toBeDisabled();
  await expect(page.getByTestId(`bulk-select-${HOA}`)).toBeDisabled();
  await page.getByTestId('bulk-submit').press('Enter');
  await page.getByTestId('bulk-submit').click({ force: true });
  await page.keyboard.press('Escape');
  expect(h.sent).toHaveLength(1);
  expect(h.sent[0].key).toMatch(/^[0-9a-f]{32}$/);
  expect(h.sent[0].body).toEqual({
    entity_type: 'users',
    action: 'deactivate',
    ids: [HOA, minh],
    confirm: true,
    params: { reason: 'Nghỉ việc' },
  });
  const lists = h.lists;
  const partial = answer('deactivate', [
    [HOA, true],
    [minh, false, 'INVALID_STATUS_TRANSITION'],
  ]);
  release((route) => reply(route, 200, partial));
  const result = page.getByTestId('bulk-result');
  await expect(result).toContainText('Một phần thất bại: 1 thành công, 1 lỗi.');
  await expect(result).toContainText('corr-ok-1');
  await expect(page.getByTestId(`bulk-item-${HOA}`)).toContainText('Thành công');
  const failed = page.getByTestId(`bulk-item-${minh}`);
  await expect(failed).toContainText('Lê Minh');
  await expect(failed).toContainText('Trạng thái hiện tại không cho phép');
  await expect(failed).toContainText('INVALID_STATUS_TRANSITION');
  await expect.poll(() => h.lists).toBeGreaterThan(lists);
  h.bulk = (route) => reply(route, 200, answer('deactivate', [[minh, true]]));
  await page.getByRole('button', { name: 'Thử lại 1 mục lỗi' }).click();
  await expect(page.getByTestId('bulk-targets')).toHaveText('Lê Minh');
  await expect(count).toContainText('1');
  await page.getByTestId('bulk-submit').click();
  await expect(page.getByTestId('bulk-result')).toContainText('1 thành công, 0 lỗi.');
  expect(h.sent).toHaveLength(2);
  expect(h.sent[1].key).not.toBe(h.sent[0].key);
  expect((h.sent[1].body as { ids: string[] }).ids).toEqual([minh]);
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await expect(page.locator('dialog[open], [role="dialog"]')).toHaveCount(0);
  await expect(count).toContainText('0');
});

test('activation reports users that were already active', async ({ page }) => {
  const activated = answer('activate', [
    [HOA, true, 'ALREADY_ACTIVE'],
    [minh, true],
  ]);
  h.bulk = (route) => reply(route, 200, activated);
  await start(page, script);
  await page.getByTestId(`bulk-select-${MINH}`).check();
  await page.getByTestId(`bulk-select-${HOA}`).check();
  await page.getByTestId('bulk-activate').click();
  await expect(page.getByTestId('bulk-reason')).toHaveCount(0);
  await page.getByTestId('bulk-submit').click();
  await expect(page.getByTestId('bulk-result')).toContainText('2 thành công, 0 lỗi.');
  await expect(page.getByTestId(`bulk-item-${HOA}`)).toContainText('Đã hoạt động từ trước');
  expect(h.sent[0].body).toEqual({ entity_type: 'users', action: 'activate', ids: [HOA, minh] });
});

test('a lost or off-contract answer keeps the frozen batch and resends it unchanged', async ({
  page,
}) => {
  h.allowed.push(`503 ${BULK}`);
  const ok = both();
  const answers: ((route: Route) => Promise<void>)[] = [
    (route) => route.abort('connectionreset'),
    (route) => reply(route, 503, '<html>', { 'x-correlation-id': 'corr-hdr-503' }),
    (route) => reply(route, 200, both({ extra: 1 })),
    (route) => reply(route, 200, both({ action: 'activate' })),
    (route) => reply(route, 200, answer('deactivate', [[HOA, true]])),
    (route) => reply(route, 200, both({ failure_count: 1 })),
    (route) => reply(route, 200, { ...ok, meta: { ...ok.meta, page: 1 } }),
    (route) => reply(route, 200, ok),
  ];
  h.bulk = (route) => answers.shift()!(route);
  await start(page, script);
  await suspendHoaAndMinh(page);
  const uncertain = page.getByTestId('bulk-uncertain');
  await expect(uncertain).toContainText(/Mã tra cứu: web-[0-9a-f]{32}/);
  await expect(page.getByTestId('bulk-reason')).toHaveValue('Nghỉ việc');
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await expect(page.getByTestId('bulk-deactivate')).toBeDisabled();
  await page.getByRole('button', { name: 'Xem yêu cầu chưa rõ kết quả' }).click();
  for (const correlation of ['corr-hdr-503', ...Array(5).fill('corr-ok-1')]) {
    await page.getByRole('button', { name: 'Gửi lại đúng yêu cầu này' }).click();
    await expect(uncertain).toContainText(correlation);
  }
  await page.getByRole('button', { name: 'Gửi lại đúng yêu cầu này' }).click();
  await expect(page.getByTestId('bulk-result')).toContainText('2 thành công, 0 lỗi.');
  expect(h.sent).toHaveLength(8);
  expect(new Set(h.sent.map((entry) => entry.key)).size).toBe(1);
  expect(new Set(h.sent.map((entry) => JSON.stringify(entry.body))).size).toBe(1);
});

test('a 403 on the batch locks the dialog and the bar for the session', async ({ page }) => {
  h.allowed.push(`403 ${BULK}`);
  h.bulk = (route) => reply(route, 403, 'not json', { 'x-correlation-id': 'corr-403' });
  await start(page, script);
  await suspendHoaAndMinh(page);
  await expect(page.getByTestId('bulk-error')).toContainText('(403)');
  await expect(page.getByTestId('bulk-submit')).toBeDisabled();
  await page.getByRole('button', { name: 'Đóng', exact: true }).click();
  await expect(page.getByTestId('bulk-locked')).toContainText('corr-403');
  await expect(page.getByTestId(`bulk-select-${HOA}`)).toHaveCount(0);
  expect(h.sent).toHaveLength(1);
});

test('400 and 409 settle without change and the next try gets a new key', async ({ page }) => {
  h.allowed.push(`400 ${BULK}`, `409 ${BULK}`);
  await start(page, script);
  for (const [status, code, text] of [
    [400, 'VALIDATION_ERROR', /bị từ chối \(400\)/],
    [409, 'IDEMPOTENCY_CONFLICT', /\(409\)/],
  ] as const) {
    h.bulk = (route) => reply(route, status, failure(code));
    if (status === 400) await suspendHoaAndMinh(page);
    else await page.getByTestId('bulk-submit').click();
    await expect(page.getByTestId('bulk-error')).toContainText(text);
    await expect(page.getByTestId('bulk-error')).toContainText(`corr-${code}`);
    await expect(page.getByTestId('bulk-reason')).toBeEnabled();
  }
  expect(new Set(h.sent.map((entry) => entry.key)).size).toBe(2);
});

test('a 401 signs the admin out, whatever its body', async ({ page }) => {
  h.allowed.push(`401 ${BULK}`);
  h.bulk = (route) => reply(route, 401, '');
  await start(page, script);
  await suspendHoaAndMinh(page);
  await expect(page.getByTestId('bulk-bar')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  await expect(page.locator('dialog[open], [role="dialog"]')).toHaveCount(0);
});

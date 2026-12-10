import { test, expect, type Page, type Request } from '@playwright/test';
import {
  SHOP,
  err,
  installApi,
  meta,
  mount,
  type Api,
  type Reply,
} from './carrier-accounts-fixtures';

// FEAT-CAR-03 Slice B (AC-CAR-03-05): the SCR-CAR-01 profile control on the real accounts tab.
// page.route plays the A1 list and PUT /carrier-accounts/{id}/permission-profile; the stub keeps
// one committed profile, so every re-read shows what the "server" holds.
const ID = '6f1c2d3e-4b5a-4c6d-8e7f-8091a2b3c4d5';
interface Server {
  profile: 'OBSERVE' | 'ACTION';
  status: string;
  puts: Request[];
  /** Queued PUT replies; 'commit-then-503' saves and loses the answer. Empty: commit, 200. */
  next: (Reply | 'commit-then-503')[];
  /** Number of upcoming list reads that fail with 503. */
  listFailures: number;
  gets: number;
}
const apis = new WeakMap<Page, { api: Api; server: Server }>();

async function start(page: Page, profile: Server['profile'], status = 'TESTING') {
  const api = await installApi(page);
  const server: Server = { profile, status, puts: [], next: [], listFailures: 0, gets: 0 };
  apis.set(page, { api, server });
  await page.route('**/api/v1/carrier-accounts', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    server.gets += 1;
    if (server.listFailures > 0) {
      server.listFailures -= 1;
      return route.fulfill({ status: 503, json: err(503, 'SERVICE_UNAVAILABLE').body });
    }
    const row = {
      id: ID,
      carrier_code: 'GHN',
      alias: 'Kho A',
      environment: 'sandbox',
      permission_profile: server.profile,
      scope: { shop_id: SHOP, warehouse_id: null },
      status: server.status,
      health: 'UNKNOWN',
      created_at: '2026-12-02T00:00:00.000Z',
    };
    return route.fulfill({ json: { data: [row], meta: { ...meta, page: 1, page_size: 50 } } });
  });
  await page.route(`**/api/v1/carrier-accounts/${ID}/permission-profile`, async (route) => {
    const req = route.request();
    server.puts.push(req);
    const reply = server.next.shift();
    if (reply && reply !== 'commit-then-503')
      return route.fulfill({ status: reply.status, json: reply.body });
    server.profile = req.postDataJSON().permission_profile;
    if (reply) return route.fulfill({ status: 503, json: err(503, 'SERVICE_UNAVAILABLE').body });
    return route.fulfill({ json: { data: { id: ID, permission_profile: server.profile }, meta } });
  });
  await mount(page);
  await expect(page.getByTestId(`carrier-account-${ID}`)).toBeVisible();
  await row(page).getByRole('button', { name: 'Quản lý Kho A' }).click();
  return server;
}
test.afterEach(async ({ page }) => {
  expect(apis.get(page)?.api.problems ?? []).toEqual([]);
});

const row = (page: Page) => page.getByTestId(`carrier-account-${ID}`);
const saved = (page: Page) => row(page).locator('dt:has-text("Quyền") + dd');
const grant = (page: Page) =>
  page.getByRole('button', { name: 'Cho phép thao tác — GHN Kho A', exact: true });
const withdraw = (page: Page) =>
  page.getByRole('button', { name: 'Chuyển về chỉ theo dõi — GHN Kho A', exact: true });
const confirm = (page: Page) => page.getByRole('button', { name: 'Xác nhận cho phép thao tác' });
const control = (page: Page) => page.getByTestId(`permission-profile-${ID}`);

test('ACTION needs confirmation; Escape cancels and the committed profile is re-read', async ({
  page,
}) => {
  const server = await start(page, 'OBSERVE');
  await expect(saved(page)).toHaveText('Chỉ theo dõi');
  await grant(page).click();
  await expect(
    page.getByRole('group', { name: /Cho phép thao tác trên tài khoản GHN Kho A/ })
  ).toBeVisible();
  await expect(confirm(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(confirm(page)).toHaveCount(0);
  await expect(grant(page)).toBeFocused();
  expect(server.puts).toHaveLength(0);

  await grant(page).click();
  const gets = server.gets;
  await confirm(page).click();
  await expect(control(page).getByRole('status')).toContainText('Đã lưu quyền: Thao tác.');
  expect(server.puts[0].postDataJSON()).toEqual({ permission_profile: 'ACTION' });
  expect(server.gets).toBeGreaterThan(gets);
  await expect(saved(page)).toHaveText('Thao tác');
  await expect(withdraw(page)).toBeFocused();
  // Partial verification: ACTION is recorded, the connection is still unverified.
  await expect(page.getByTestId(`verification-note-${ID}`)).toContainText('chưa được xác minh');
  await expect(row(page)).toContainText('Đang chờ kiểm tra kết nối');
});

test('a lost answer re-reads the list; if that fails, changing waits for Tải lại', async ({
  page,
}) => {
  const server = await start(page, 'OBSERVE');
  server.next.push('commit-then-503');
  await grant(page).click();
  await confirm(page).click();
  await expect(control(page).getByRole('alert')).toContainText('Chưa xác nhận được kết quả');
  await expect(control(page).getByRole('alert')).not.toContainText('server text');
  await expect(saved(page)).toHaveText('Thao tác');
  await expect(withdraw(page)).toHaveAttribute('aria-disabled', 'false');

  server.next.push('commit-then-503');
  server.listFailures = 1;
  await withdraw(page).click();
  await expect(control(page).getByRole('alert')).toContainText('Chưa tải lại được danh sách');
  // The row keeps the old value and cannot be changed from it.
  await expect(saved(page)).toHaveText('Thao tác');
  await expect(withdraw(page)).toHaveAttribute('aria-disabled', 'true');
  await withdraw(page).click({ force: true });
  expect(server.puts).toHaveLength(2);
  await control(page).getByRole('button', { name: 'Tải lại' }).click();
  await expect(saved(page)).toHaveText('Chỉ theo dõi');
  await expect(grant(page)).toHaveAttribute('aria-disabled', 'false');
});

test('withdrawing to OBSERVE sends without confirmation', async ({ page }) => {
  const server = await start(page, 'ACTION', 'ACTIVE');
  await expect(page.getByTestId(`verification-note-${ID}`)).toContainText('năng lực được hãng');
  await withdraw(page).click();
  await expect(control(page).getByRole('status')).toContainText('Đã lưu quyền: Chỉ theo dõi.');
  expect(server.puts[0].postDataJSON()).toEqual({ permission_profile: 'OBSERVE' });
  await expect(saved(page)).toHaveText('Chỉ theo dõi');
});

test('validation allows another try; forbidden and fresh-MFA lock the control', async ({
  page,
}) => {
  const server = await start(page, 'OBSERVE');
  server.next.push(err(400, 'VALIDATION_ERROR'), err(403, 'MFA_FRESH_AUTH_REQUIRED'));
  await grant(page).click();
  await confirm(page).click();
  await expect(control(page).getByRole('alert')).toContainText('không hợp lệ nên chưa được lưu');
  await expect(grant(page)).toHaveAttribute('aria-disabled', 'false');
  await grant(page).click();
  await confirm(page).click();
  await expect(control(page).getByRole('alert')).toContainText('xác thực lại hai yếu tố');
  await expect(control(page).getByRole('link', { name: 'Đăng nhập lại' })).toBeVisible();
  await expect(grant(page)).toHaveAttribute('aria-disabled', 'true');

  await mount(page);
  await row(page).getByRole('button', { name: 'Quản lý Kho A' }).click();
  server.next.push(err(403, 'FORBIDDEN'));
  await grant(page).click();
  await confirm(page).click();
  await expect(control(page).getByRole('alert')).toContainText('không có quyền đổi quyền');
  await expect(grant(page)).toHaveAttribute('aria-disabled', 'true');
  await grant(page).click({ force: true });
  await expect(confirm(page)).toHaveCount(0);
  expect(server.puts).toHaveLength(3);
  await expect(saved(page)).toHaveText('Chỉ theo dõi');
});

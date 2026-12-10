import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page, type Route } from '@playwright/test';
import {
  SHOP,
  err,
  expectSignedOut,
  installApi,
  mount,
  type Api,
  type Reply,
} from './carrier-accounts-fixtures';

// FEAT-CAR-07 Slice B (AC-CAR-07-09/10): the SCR-CAR-01 health column on stubbed A1/A2 transport.
const STATUSES = ['HEALTHY', 'DEGRADED', 'DOWN', 'STALE', 'UNKNOWN'] as const;
const id = (n: number) => `7c9e6679-7425-40de-944b-00000000000${n}`;
const account = (n: number) => ({
  id: id(n),
  carrier_code: 'GHN',
  alias: `GHN Kho ${n}`,
  environment: 'sandbox',
  permission_profile: 'OBSERVE',
  scope: { shop_id: SHOP, warehouse_id: null },
  ...{ status: 'ACTIVE', health: 'UNKNOWN', created_at: '2026-12-02T00:00:00.000Z' },
});
const health = (n: number) => ({
  carrier_account_id: id(n),
  carrier_code: 'GHN',
  alias: `GHN Kho ${n}`,
  environment: 'sandbox',
  status: STATUSES[n],
  calls: n === 4 ? 0 : 6,
  failures: n === 2 ? 4 : 0,
  error_rate: n === 4 ? null : n === 2 ? 0.6667 : 0,
  latency_p50_ms: n === 4 ? null : 500,
  latency_p95_ms: n === 4 ? null : 1000,
  last_success_at: n === 4 ? null : '2026-12-04T01:30:00.000Z',
  last_failure_at: n === 2 ? '2026-12-04T01:30:30.000Z' : null,
  data_freshness_seconds: n === 4 ? null : 60,
});
const listMeta = { correlation_id: 'corr-list', page: 1, page_size: 50 };
const healthMeta = { ...listMeta, correlation_id: 'corr-health', page_size: 200 };
const accounts: Reply = {
  status: 200,
  body: { data: [0, 1, 2, 3, 4].map(account), meta: listMeta },
};

const apis = new WeakMap<Page, { api: Api; health: Reply[]; gets: number }>();
test.beforeEach(async ({ page }) => {
  const api = await installApi(page);
  const state = { api, health: [] as Reply[], gets: 0 };
  await page.route('**/api/v1/carrier-health**', (route) => {
    state.gets += 1;
    const reply = state.health.shift() ?? {
      status: 200,
      body: { data: [0, 1, 2, 3, 4].map(health), meta: healthMeta },
    };
    return route.fulfill({ status: reply.status, json: reply.body });
  });
  apis.set(page, state);
});
test.afterEach(async ({ page }) => {
  expect(apis.get(page)!.api.problems).toEqual([]);
});

const cell = (page: Page, n: number) =>
  page.getByTestId(`carrier-account-${id(n)}`).getByTestId('account-health');

test('AC-CAR-07-09 each status has a Vietnamese chip and last successful call', async ({
  page,
}) => {
  const s = apis.get(page)!;
  s.api.list.push(accounts);
  await mount(page);
  const labels = [
    'Hoạt động tốt',
    'Chậm hoặc lỗi một phần',
    'Gián đoạn',
    'Lâu chưa gọi thành công',
    'Chưa có dữ liệu',
  ];
  for (const [n, label] of labels.entries()) {
    await expect(cell(page, n)).toContainText('Sức khỏe kết nối');
    await expect(cell(page, n).locator(`[data-status="${STATUSES[n]}"]`)).toHaveText(label);
  }
  // The health row wins over the list's UNKNOWN; 01:30 UTC is shown in business time.
  await expect(cell(page, 2)).toContainText('Gọi thành công gần nhất:');
  await expect(cell(page, 2)).toContainText('08:30:00');
  await expect(cell(page, 2)).toContainText('giờ Việt Nam');
  await expect(cell(page, 4)).toContainText('Chưa có lần gọi thành công trong 7 ngày qua.');
  await expect(page.getByTestId('health-error')).toHaveCount(0);
  expect(s.gets).toBe(1);
});

test('AC-CAR-07-11 opens metrics with the keyboard and keeps empty data distinct from zero', async ({
  page,
}) => {
  apis.get(page)!.api.list.push(accounts);
  await mount(page);
  const down = page.getByTestId(`carrier-account-${id(2)}`);
  const summary = down.getByRole('button', { name: 'Quản lý GHN Kho 2' });
  await expect(summary).toBeVisible();
  await expect(down.getByText('Tỷ lệ lỗi gần đây')).toBeHidden();
  await summary.focus();
  await expect(summary).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(down.getByText('66,67% (4/6 lỗi)')).toBeVisible();
  await expect(down.getByText('500 ms', { exact: true })).toBeVisible();
  await expect(down.getByText('1.000 ms', { exact: true })).toBeVisible();
  await expect(down.getByText('1 phút trước')).toBeVisible();
  await expect(down.getByText(/08:30:30/)).toBeVisible();

  await page.getByRole('button', { name: 'Quản lý GHN Kho 4' }).click();
  const unknown = page.getByTestId(`carrier-account-${id(4)}`);
  await expect(unknown.getByText('Chưa có cuộc gọi trong kỳ đo')).toBeVisible();
  await expect(unknown.getByText('Chưa có mẫu độ trễ')).toHaveCount(2);
  await expect(unknown.getByText('Chưa có dữ liệu thành công')).toBeVisible();
  expect(
    (await new AxeBuilder({ page }).include('[data-testid="accounts-list"]').analyze()).violations
  ).toEqual([]);
});

test('AC-CAR-07-10 loading, empty, forbidden, expired and 503 states', async ({ page }) => {
  const s = apis.get(page)!;
  // Empty: the list's own empty state, and no health read.
  await expect(page.getByTestId('accounts-empty')).toBeVisible();
  expect(s.gets).toBe(0);

  // Loading: the column says it is loading while the read is held.
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  const hold = async (route: Route) => {
    await held;
    return route.fallback();
  };
  await page.route('**/api/v1/carrier-health**', hold);
  s.api.list.push(accounts);
  await mount(page);
  await expect(page.getByTestId('health-loading')).toContainText('Đang tải sức khỏe kết nối');
  await expect(cell(page, 0)).toContainText('Đang tải thời điểm gọi thành công');
  release();
  await expect(page.getByTestId('health-loading')).toHaveCount(0);
  // Only the holding handler: the beforeEach stub must keep answering the later reads.
  await page.unroute('**/api/v1/carrier-health**', hold);

  // 503: the list stays, the notice gives the correlation ID and a retry that recovers.
  s.health.push(err(503, 'SERVICE_UNAVAILABLE'));
  s.api.list.push(accounts);
  await mount(page);
  const notice = page.getByTestId('health-error');
  await expect(notice).toContainText('Chưa tải được sức khỏe kết nối');
  await notice.getByText('Chi tiết kỹ thuật').click();
  await expect(notice.getByText('corr-car02-b', { exact: true })).toBeVisible();
  await expect(notice).not.toContainText('server text');
  await expect(cell(page, 2)).toContainText('Chưa tải được thời điểm gọi thành công.');
  await expect(page.getByTestId('accounts-list')).toContainText('GHN · GHN Kho 2');
  await notice.getByRole('button', { name: 'Tải lại sức khỏe kết nối' }).click();
  await expect(notice).toHaveCount(0);
  await expect(cell(page, 2)).toContainText('Gọi thành công gần nhất:');

  // Forbidden: no retry, guidance instead.
  s.health.push(err(403, 'FORBIDDEN'));
  s.api.list.push(accounts);
  await mount(page);
  await expect(notice).toContainText('không có quyền xem sức khỏe kết nối');
  await expect(notice.getByRole('button')).toHaveCount(0);

  // Expired: a sign-in link that clears the local session.
  s.health.push(err(401, 'UNAUTHORIZED'));
  s.api.list.push(accounts);
  await mount(page);
  await expect(notice).toContainText('Phiên đăng nhập đã hết hạn');
  await notice.getByRole('link', { name: 'Đăng nhập lại' }).click();
  await expectSignedOut(page);
});

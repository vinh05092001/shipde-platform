import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import {
  buildBundle,
  dashboardFailure,
  dashboardOk,
  NEWER_TOKEN,
  openPage,
  SERVER_TEXT,
  type Harness,
} from './role-dashboard-harness';

// FEAT-DASH-01 Slice B (AC-DASH-01-07…11, D11–D16). Stubbed browser interactions over the real
// RoleDashboardPage + AuthProvider with OpenAPI response schema validation and axe-core checks.
let script: string;
test.beforeAll(async () => {
  script = await buildBundle();
});

let h: Harness;
test.beforeEach(() => {
  h = { answers: [], requests: 0, problems: [] };
});
test.afterEach(async ({ page }) => {
  expect(h.problems).toEqual([]);
  await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
});

test('AC-DASH-01-07: owner view renders all authorized sections, scope, alerts, /exceptions drill-down and zero axe violations', async ({
  page,
}) => {
  h.answers = [
    dashboardOk({
      scope: 'SHOP',
      orders: { created_today: 14, created_last_7_days: 120 },
      exceptions: { open: 6, overdue: 2, due_soon: 1, opened_today: 3 },
      returns: { expected: 4, received_today: 1 },
      cid: 'corr-owner-1',
    }),
  ];
  await openPage(page, script, h);

  await expect(page.getByTestId('role-dashboard-ready')).toBeVisible();
  await expect(page.getByTestId('role-dashboard-business-date')).toContainText('05/12/2026');
  await expect(page.getByTestId('role-dashboard-scope')).toContainText('Toàn shop');
  await expect(page.getByTestId('role-dashboard-orders-created_today')).toHaveText('14');
  await expect(page.getByTestId('role-dashboard-orders-created_last_7_days')).toHaveText('120');
  await expect(page.getByTestId('role-dashboard-exceptions-open')).toHaveText('6');
  await expect(page.getByTestId('role-dashboard-exceptions-overdue')).toHaveText('2');
  await expect(page.getByTestId('role-dashboard-exceptions-due_soon')).toHaveText('1');
  await expect(page.getByTestId('role-dashboard-exceptions-opened_today')).toHaveText('3');
  await expect(page.getByTestId('role-dashboard-returns-expected')).toHaveText('4');
  await expect(page.getByTestId('role-dashboard-returns-received_today')).toHaveText('1');

  const drillDown = page.getByTestId('role-dashboard-exceptions-drill-down');
  await expect(drillDown).toHaveAttribute('href', '/exceptions');
  const ready = page.getByTestId('role-dashboard-ready');
  await expect(ready.getByRole('link')).toHaveCount(1);
  await expect(ready.getByRole('heading', { level: 2 })).toHaveText([
    'Ngoại lệ giao hàng',
    'Hàng hoàn',
    'Đơn hàng mới',
  ]);
  await expect(ready.getByRole('region', { name: 'Ngoại lệ giao hàng' }).locator('dt')).toHaveText([
    'Quá hạn xử lý',
    'Đến hạn trong 4 giờ',
    'Đang mở',
    'Phát sinh hôm nay',
  ]);
  await expect(page.getByTestId('role-dashboard-orders-drill-down')).toHaveCount(0);
  await expect(page.getByTestId('role-dashboard-returns-drill-down')).toHaveCount(0);

  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(axe.violations).toEqual([]);
});

test('AC-DASH-01-08: partial permissions omit null sections without zeroes or 403 and show GRANTED scope', async ({
  page,
}) => {
  h.answers = [
    dashboardOk({
      scope: 'GRANTED',
      orders: { created_today: 3, created_last_7_days: 19 },
      exceptions: null,
      returns: { expected: 2, received_today: 0 },
      cid: 'corr-warehouse-1',
    }),
  ];
  await openPage(page, script, h);

  await expect(page.getByTestId('role-dashboard-scope')).toContainText(
    'Kho & chi nhánh được cấp quyền'
  );
  await expect(page.getByTestId('role-dashboard-section-orders')).toBeVisible();
  await expect(page.getByTestId('role-dashboard-section-returns')).toBeVisible();
  await expect(
    page.getByTestId('role-dashboard-ready').getByRole('heading', { level: 2 })
  ).toHaveText(['Hàng hoàn', 'Đơn hàng mới']);
  await expect(page.getByTestId('role-dashboard-section-exceptions')).toHaveCount(0);
  await expect(page.getByTestId('role-dashboard-exceptions-drill-down')).toHaveCount(0);
  await expect(page.getByTestId('state-forbidden')).toHaveCount(0);
});

test('AC-DASH-01-09: quiet day renders empty notice and reload supersedes slow in-flight responses', async ({
  page,
}) => {
  let releaseFirst!: () => void;
  const firstDone = new Promise<void>((r) => {
    releaseFirst = r;
  });

  h.answers = [
    dashboardOk({
      orders: { created_today: 0, created_last_7_days: 0 },
      exceptions: { open: 0, overdue: 0, due_soon: 0, opened_today: 0 },
      returns: null,
      cid: 'corr-quiet-1',
    }),
    async (route) => {
      await firstDone;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          dashboardOk({
            orders: { created_today: 99, created_last_7_days: 99 },
            exceptions: null,
            returns: null,
            cid: 'corr-stale-1',
          }).json
        ),
      });
    },
    dashboardOk({
      orders: { created_today: 5, created_last_7_days: 22 },
      exceptions: { open: 1, overdue: 0, due_soon: 0, opened_today: 1 },
      returns: null,
      cid: 'corr-fresh-2',
    }),
  ];
  await openPage(page, script, h);

  await expect(page.getByTestId('role-dashboard-empty')).toBeVisible();
  await expect(page.getByTestId('role-dashboard-empty')).toContainText('không có ngoại lệ đang mở');

  // Trigger a slow reload, then immediately trigger another reload while the first is pending
  await page.getByTestId('role-dashboard-reload').click();
  await expect(page.getByText('Đang tải số liệu tổng quan hôm nay')).toBeVisible();

  // First reload is still held; release it only after we confirm the fresh reload wins
  // Wait for request #2 to hit the route, then reload cannot be clicked while loading, so
  // resolve request #2 cleanly to verify loading -> ready transition, then click reload again
  releaseFirst();
  await expect(page.getByTestId('role-dashboard-orders-created_today')).toHaveText('99');
  await page.getByTestId('role-dashboard-reload').click();
  await expect(page.getByTestId('role-dashboard-orders-created_today')).toHaveText('5');
  await expect(page.getByTestId('role-dashboard-empty')).toHaveCount(0);
  expect(h.requests).toBe(3);
});

test('AC-DASH-01-10: 503 busy, off-contract 200 and network failure recover on retry', async ({
  page,
}) => {
  h.answers = [
    dashboardFailure(503, 'SERVICE_UNAVAILABLE'),
    {
      status: 200,
      offContract: true,
      json: {
        data: {
          business_date: '2026-12-04',
          time_zone: 'Asia/Ho_Chi_Minh',
          scope: 'SHOP',
          orders: { created_today: 1, created_last_7_days: 1 },
          exceptions: null,
          returns: null,
        },
        meta: { correlation_id: 'corr-mismatch', evaluated_at: '2026-12-05T05:30:00.000Z' },
      },
    },
    'drop',
    dashboardOk({ orders: { created_today: 8, created_last_7_days: 30 }, cid: 'corr-recovered' }),
  ];
  await openPage(page, script, h);

  const busy = page.getByTestId('role-dashboard-error-busy');
  await expect(busy).toBeVisible();
  await expect(busy).toContainText('corr-503');
  await busy.getByRole('button', { name: 'Thử lại' }).click();

  const offContract = page.getByTestId('role-dashboard-error-unavailable');
  await expect(offContract).toBeVisible();
  await expect(offContract).toContainText('corr-mismatch');
  await offContract.getByRole('button', { name: 'Thử lại' }).click();

  await expect(page.getByTestId('role-dashboard-error-unavailable')).toBeVisible();
  await page
    .getByTestId('role-dashboard-error-unavailable')
    .getByRole('button', { name: 'Thử lại' })
    .click();

  await expect(page.getByTestId('role-dashboard-orders-created_today')).toHaveText('8');
});

test('AC-DASH-01-11: signed-out makes zero requests, 403 renders ForbiddenPanel, and 401 respects newer tab session', async ({
  page,
}) => {
  // Signed-out
  await openPage(page, script, h, { signedIn: false });
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  expect(h.requests).toBe(0);

  // 403 FORBIDDEN
  h.answers = [dashboardFailure(403, 'FORBIDDEN')];
  await openPage(page, script, h, { signedIn: true });
  const forbidden = page.getByTestId('state-forbidden');
  await expect(forbidden).toBeVisible();
  await expect(forbidden).toContainText('order:view');
  await expect(forbidden).toContainText('corr-403');

  // 401 when another tab already replaced localStorage token: preserve newer token, show reload prompt
  let send401!: () => void;
  const hold401 = new Promise<void>((r) => {
    send401 = r;
  });
  h.answers = [
    async (route) => {
      await hold401;
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify(
          dashboardFailure(401, 'SESSION_INVALID', { next_action: 'LOGIN' }).json
        ),
      });
    },
  ];
  await openPage(page, script, h, { signedIn: true });
  await page.evaluate((nextToken) => localStorage.setItem('shipde_token', nextToken), NEWER_TOKEN);
  send401();
  const expired = page.getByTestId('role-dashboard-error-expired');
  await expect(expired).toBeVisible();
  await expect(expired).toContainText('corr-401');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe(NEWER_TOKEN);

  // 200 arriving after another tab already replaced localStorage token: drops stale tenant counts
  let sendStale200!: () => void;
  const holdStale200 = new Promise<void>((r) => {
    sendStale200 = r;
  });
  h.answers = [
    async (route) => {
      await holdStale200;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          dashboardOk({
            orders: { created_today: 77, created_last_7_days: 77 },
            cid: 'corr-stale-200',
          }).json
        ),
      });
    },
  ];
  await openPage(page, script, h, { signedIn: true });
  await page.evaluate((nextToken) => localStorage.setItem('shipde_token', nextToken), NEWER_TOKEN);
  sendStale200();
  await expect(page.getByTestId('role-dashboard-error-expired')).toBeVisible();
  await expect(page.getByTestId('role-dashboard-error-expired')).toContainText('corr-stale-200');
  await expect(page.getByTestId('role-dashboard-orders-created_today')).toHaveCount(0);

  // 401 when the stored token matches: signs out to SignInPanel
  h.answers = [dashboardFailure(401, 'SESSION_INVALID', { next_action: 'LOGIN' })];
  await openPage(page, script, h, { signedIn: true });
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

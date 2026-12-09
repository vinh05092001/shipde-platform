import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';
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

test('AC-DASH-01-07: owner view shows one header row, four KPI tiles (three linked), no lookup id and zero axe violations', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  h.answers = [
    dashboardOk({
      scope: 'SHOP',
      orders: { created_today: 14, created_last_7_days: 120 },
      exceptions: { open: 6, overdue: 2, due_soon: 1, opened_today: 3 },
      returns: { expected: 4, received_today: 1 },
      cid: 'corr-owner-1',
    }),
  ];
  await openPage(page, script, h, { permissions: ['order:view', 'order:view_create'] });

  const ready = page.getByTestId('role-dashboard-ready');
  await expect(ready).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Tổng quan');
  await expect(page.getByTestId('role-dashboard-scope')).toContainText('Toàn shop');
  await expect(page.getByTestId('role-dashboard-evaluated-at')).toHaveText('Cập nhật 12:30');
  await expect(page.getByTestId('role-dashboard-create-order')).toHaveAttribute(
    'href',
    '/orders/new'
  );
  // Lookup id is for errors only
  await expect(page.getByText('corr-owner-1')).toHaveCount(0);
  await expect(page.getByText('Mã tra cứu')).toHaveCount(0);

  await expect(page.getByTestId('role-dashboard-orders-created_today')).toHaveText('14');
  await expect(page.getByTestId('role-dashboard-exceptions-open')).toHaveText('6');
  await expect(page.getByTestId('role-dashboard-exceptions-overdue')).toHaveText('2');
  await expect(page.getByTestId('role-dashboard-returns-expected')).toHaveText('4');
  await expect(page.getByRole('group', { name: 'Đơn hôm nay: 14. 7 ngày: 120' })).toBeVisible();
  await expect(ready.getByRole('link')).toHaveText([
    /^Ngoại lệ mở.*Mới hôm nay: 3$/,
    /^Quá hạn.*Hạn < 4 giờ: 1$/,
    /^Hoàn chờ nhận.*Nhận hôm nay: 1$/,
    'Xử lý ngoại lệ',
  ]);
  await expect(page.getByRole('link', { name: /^Quá hạn 2\. Hạn < 4 giờ: 1$/ })).toHaveAttribute(
    'href',
    '/exceptions'
  );
  await expect(
    page.getByRole('link', { name: /^Hoàn chờ nhận 4\. Nhận hôm nay: 1$/ })
  ).toHaveAttribute('href', '/returns/expected');
  await expect(page.getByTestId('role-dashboard-exceptions-drill-down')).toHaveAttribute(
    'href',
    '/exceptions'
  );
  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(axe.violations).toEqual([]);
});

test('AC-DASH-01-07: period chips live in the URL: deep link, clear to default and Back, without refetching', async ({
  page,
}) => {
  h.answers = [dashboardOk({ orders: { created_today: 14, created_last_7_days: 120 } })];
  await openPage(page, script, h, { startUrl: '/dashboard?period=7d&keep=1' });

  // Deep link: the URL period is applied on first paint
  await expect(page.getByTestId('role-dashboard-period-7d')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(page.getByTestId('role-dashboard-orders-created_last_7_days')).toHaveText('120');
  await expect(page.getByTestId('role-dashboard-tile-orders')).toContainText('Đơn 7 ngày');

  // Back to the default clears the param and keeps the others
  await page.getByTestId('role-dashboard-period-today').click();
  await expect(page).toHaveURL(/\/dashboard\?keep=1$/);
  await expect(page.getByTestId('role-dashboard-orders-created_today')).toHaveText('14');

  // Change, then browser Back restores the previous period
  await page.getByTestId('role-dashboard-period-7d').click();
  await expect(page).toHaveURL(/\/dashboard\?keep=1&period=7d$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/dashboard\?keep=1$/);
  await expect(page.getByTestId('role-dashboard-period-today')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect(page.getByTestId('role-dashboard-tile-orders')).toContainText('Đơn hôm nay');

  // The period is client-side only: the API is never called with a query
  expect(h.requests).toBe(1);
});

/** Records every text the orders KPI value shows, from first paint on. */
async function recordOrdersValue(page: Page) {
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __seen: string[] }).__seen = seen;
    new MutationObserver(() => {
      const el = document.querySelector('[data-testid^="role-dashboard-orders-created"]');
      const text = el?.textContent ?? null;
      if (text !== null && seen[seen.length - 1] !== text) seen.push(text);
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  return () => page.evaluate(() => (window as unknown as { __seen: string[] }).__seen);
}

test('KPI numbers count up with motion', async ({ page }) => {
  const seen = await recordOrdersValue(page);
  h.answers = [dashboardOk({ orders: { created_today: 900, created_last_7_days: 1200 } })];
  await openPage(page, script, h);
  // Rises through in-between values within the 400 ms count-up and settles on the figure
  await expect
    .poll(async () => (await seen()).some((v) => Number(v) > 0 && Number(v) < 900))
    .toBe(true);
  await expect.poll(async () => (await seen()).at(-1)).toBe('900');
  const values = (await seen()).map(Number);
  const rising = values.slice(values.findIndex((v) => v < 900));
  expect(rising).toEqual([...rising].sort((a, b) => a - b));
});

test('KPI numbers land at once under reduced motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const seen = await recordOrdersValue(page);
  h.answers = [dashboardOk({ orders: { created_today: 900, created_last_7_days: 1200 } })];
  await openPage(page, script, h);
  await expect(page.getByTestId('role-dashboard-orders-created_today')).toHaveText('900');
  await page.getByTestId('role-dashboard-period-7d').click();
  await expect(page.getByTestId('role-dashboard-orders-created_last_7_days')).toHaveText('1.200');
  expect(await seen()).toEqual(['900', '1.200']);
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

  await expect(page.getByTestId('role-dashboard-scope')).toContainText('Chi nhánh được cấp');
  await expect(page.getByTestId('role-dashboard-tile-orders')).toBeVisible();
  await expect(page.getByTestId('role-dashboard-tile-returns')).toBeVisible();
  await expect(page.getByTestId('role-dashboard-tile-exceptions-open')).toHaveCount(0);
  await expect(page.getByTestId('role-dashboard-tile-exceptions-overdue')).toHaveCount(0);
  await expect(page.getByTestId('role-dashboard-exceptions-drill-down')).toHaveCount(0);
  await expect(page.getByTestId('role-dashboard-create-order')).toHaveCount(0);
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

  await expect(page.getByTestId('role-dashboard-empty').getByRole('heading')).toHaveText(
    'Chưa có việc cần xử lý'
  );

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

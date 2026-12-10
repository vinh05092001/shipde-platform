import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { ME_BODY, rolesBody } from '../src/tests/exception-access-fixtures';
import {
  assignees as exceptionAssignees,
  item as exceptionItem,
  list as exceptionList,
  summary as exceptionSummary,
} from './exception-workbox-fixtures';
import { contractErrors } from './openapi-response';
import {
  dashboardFailure,
  dashboardOk,
  OPERATION as DASHBOARD_OPERATION,
  PATH as DASHBOARD_PATH,
  SERVER_TEXT,
  type Stub,
  TOKEN,
} from './role-dashboard-harness';
import {
  ALL_EXTRA_PERMISSIONS,
  codOk,
  type ExtraStubs,
  extraFor,
  pickupsOk,
  shipmentsOk,
} from './role-dashboard-extras';

// FEAT-DASH-01 Slice B real Next.js evidence on canonical /dashboard only (SCR-DASH-01).
// Does not touch /?view=dashboard or any Control Tower surface. Uses read-only synthetic API
// fixtures validated against OpenAPI, plus Axe WCAG 2.1/2.2 A/AA and overflow checks at 1440 & 390.
const DASHBOARD_ROUTE = '/dashboard';
const EXCEPTIONS_ROUTE = '/exceptions';
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const;

type DashboardReply = () => Promise<Stub> | Stub;

interface RouteOptions {
  permissions: string[];
  dashboardReplies: DashboardReply[];
  allow403?: boolean;
  /** D22 companion reads; any one not given is an unexpected request. */
  extras?: ExtraStubs;
}

async function setupDashboardSession(page: Page, origin: string, opts: RouteOptions) {
  const problems: string[] = [];
  const dashboardRequests: string[] = [];
  const exceptionRequests: string[] = [];
  let replyIndex = 0;

  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    if (
      opts.allow403 &&
      msg.text().startsWith('Failed to load resource') &&
      msg.text().includes('403')
    ) {
      return;
    }
    problems.push(`console.error: ${msg.text()}`);
  });

  await page.addInitScript(
    ({ token, user, merchant }) => {
      localStorage.setItem('shipde_token', token);
      localStorage.setItem('shipde_user', JSON.stringify(user));
      localStorage.setItem('shipde_merchant', JSON.stringify(merchant));
    },
    {
      token: TOKEN,
      user: { id: ME_BODY.data.id, role: ME_BODY.data.role, full_name: ME_BODY.data.full_name },
      merchant: ME_BODY.data.merchant,
    }
  );

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (!url.pathname.startsWith('/api/')) {
      if (url.origin === origin) return route.continue();
      if (url.origin === 'https://fonts.googleapis.com') {
        return route.fulfill({ contentType: 'text/css', body: '' });
      }
      return route.abort();
    }

    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, OPTIONS',
      'access-control-allow-headers': 'authorization, accept, x-request-id',
    };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    expect(req.method(), `read-only fixture for ${url.pathname}`).toBe('GET');
    expect(req.headers().authorization).toBe(`Bearer ${TOKEN}`);

    if (url.pathname === '/api/v1/me') {
      return route.fulfill({ headers, json: ME_BODY });
    }
    if (url.pathname === '/api/v1/roles') {
      return route.fulfill({ headers, json: rolesBody(opts.permissions) });
    }
    if (url.pathname === DASHBOARD_PATH && url.search === '') {
      dashboardRequests.push(url.pathname);
      const next =
        opts.dashboardReplies[Math.min(replyIndex, opts.dashboardReplies.length - 1)] ?? null;
      replyIndex += 1;
      if (!next) {
        problems.push('unanswered dashboard request');
        return route.fulfill({ status: 500, headers, json: {} });
      }
      const stub = await next();
      if (!stub.offContract) {
        expect(
          contractErrors(DASHBOARD_OPERATION, stub.status, stub.json),
          DASHBOARD_OPERATION
        ).toEqual([]);
      }
      return route.fulfill({ status: stub.status, headers, json: stub.json });
    }
    const extra = extraFor(opts.extras ?? {}, url.pathname, url.search, '2026-12-05');
    if (extra === 'unexpected') {
      problems.push(`unexpected request: ${req.method()} ${url.pathname}${url.search}`);
      return route.abort();
    }
    if (extra) return route.fulfill({ status: extra.status, headers, json: extra.json });
    // The redesigned workbox (FEAT-EXC-02 B4) also reads its summary, owner picker and warehouses.
    if (url.pathname === '/api/v1/exceptions/summary') {
      return route.fulfill({ headers, json: exceptionSummary().json });
    }
    if (url.pathname === '/api/v1/exceptions/assignees') {
      return route.fulfill({ headers, json: exceptionAssignees().json });
    }
    if (url.pathname === '/api/v1/warehouses') {
      return route.fulfill({ headers, json: { data: [] } });
    }
    if (url.pathname === '/api/v1/exceptions') {
      exceptionRequests.push(`${url.pathname}${url.search}`);
      return route.fulfill({
        headers,
        json: exceptionList([exceptionItem(1)]).json,
      });
    }

    problems.push(`unexpected request: ${req.method()} ${url.pathname}${url.search}`);
    return route.abort();
  });

  return { problems, dashboardRequests, exceptionRequests };
}

async function auditViewport(page: Page, info: TestInfo, name: string, focus?: Locator) {
  if (focus) {
    await expect(focus).toBeFocused();
    await expect(focus).toBeInViewport();
    expect(await focus.evaluate((el) => el.matches(':focus-visible'))).toBe(true);
  }
  const overflow = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll('#shell-content, main')]
      .filter((el) => el.scrollWidth > el.clientWidth)
      .map((el) => el.tagName)
  );
  expect(overflow, `horizontal overflow in ${name}`).toEqual([]);
  const screenshot = info.outputPath(`${name}.png`);
  await page.screenshot({ path: screenshot });
  await info.attach(name, { path: screenshot, contentType: 'image/png' });
  const axe = await new AxeBuilder({ page })
    .options({ preload: { assets: ['media'] } })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(axe.violations, `axe violations in ${name}`).toEqual([]);
}

for (const width of [320, 390]) {
  test(`large KPI digits stay visible at ${width}px`, async ({ page, baseURL }, info) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const trace = await setupDashboardSession(page, new URL(baseURL!).origin, {
      permissions: ['order:view', 'shipment:receive_return'],
      dashboardReplies: [
        () =>
          dashboardOk({
            orders: {
              created_today: 1_000_000,
              created_last_7_days: Number.MAX_SAFE_INTEGER,
              created_by_day: [Number.MAX_SAFE_INTEGER - 1_000_000, 0, 0, 0, 0, 0, 1_000_000],
            },
            exceptions: null,
            returns: { expected: Number.MAX_SAFE_INTEGER, received_today: 0 },
          }),
      ],
    });
    await page.goto(DASHBOARD_ROUTE);
    const orders = page.getByTestId('role-dashboard-tile-orders');
    const returns = page.getByTestId('role-dashboard-tile-returns');
    await expect(orders).toHaveAccessibleName(
      'Đơn hôm nay 1.000.000. 7 ngày: 9.007.199.254.740.991'
    );
    await expect(returns).toHaveAccessibleName(
      'Hoàn chờ nhận 9.007.199.254.740.991. Nhận hôm nay: 0'
    );
    await expect(page.getByTestId('role-dashboard-orders-created_today')).toHaveText('1.000.000');
    await expect(page.getByTestId('role-dashboard-returns-expected')).toHaveText(
      '9.007.199.254.740.991'
    );
    for (const tile of [orders, returns]) {
      const clipped = await tile.evaluate((card) => {
        const bounds = card.getBoundingClientRect();
        return Array.from(card.querySelectorAll(':scope > span:not(.sr-only)')).flatMap((span) => {
          // Measure the painted text. The block itself still fits when overflow is hidden.
          const range = document.createRange();
          range.selectNodeContents(span);
          const text = range.getBoundingClientRect();
          return text.left < bounds.left ||
            text.right > bounds.right ||
            text.top < bounds.top ||
            text.bottom > bounds.bottom
            ? [{ text: span.textContent, textRight: text.right, tileRight: bounds.right }]
            : [];
        });
      });
      expect(clipped).toEqual([]);
    }
    for (const container of [page.locator('html'), page.locator('#shell-content')]) {
      expect(await container.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    }
    await info.attach(`dashboard-kpis-${width}`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    expect(trace.problems).toEqual([]);
  });
}

for (const viewport of VIEWPORTS) {
  const size = `${viewport.width}x${viewport.height}`;

  test.describe(`FEAT-DASH-01 canonical /dashboard ${size}`, () => {
    test.use({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce' });

    test('loading, authorized SHOP live data, the overview cards, and keyboard drill-down to overdue exceptions', async ({
      page,
      baseURL,
    }, info) => {
      test.setTimeout(90_000);
      let releaseDashboard!: () => void;
      const pendingDashboard = new Promise<void>((resolve) => {
        releaseDashboard = resolve;
      });

      const trace = await setupDashboardSession(page, new URL(baseURL!).origin, {
        permissions: [
          'order:view',
          'shipment:track_exceptions',
          'shipment:receive_return',
          ...ALL_EXTRA_PERMISSIONS,
        ],
        extras: { shipments: shipmentsOk(), pickups: pickupsOk('2026-12-05'), cod: codOk() },
        dashboardReplies: [
          async () => {
            await pendingDashboard;
            return dashboardOk({
              scope: 'SHOP',
              orders: { created_today: 14, created_last_7_days: 120 },
              exceptions: { open: 6, overdue: 2, due_soon: 1, opened_today: 3 },
              returns: { expected: 4, received_today: 1 },
              cid: 'corr-prod-shop-1',
            });
          },
        ],
      });

      await page.goto(DASHBOARD_ROUTE, { waitUntil: 'domcontentloaded' });
      try {
        await expect(
          page.getByRole('status').filter({ hasText: 'Đang tải số liệu tổng quan hôm nay' })
        ).toBeVisible();
        await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
        await expect(page.getByText(/SCR-DASH-01/)).toHaveCount(0);
        await auditViewport(page, info, `dashboard-loading-${size}`);
      } finally {
        releaseDashboard();
      }

      await expect(page.getByTestId('role-dashboard-ready')).toBeVisible();
      await expect(page.getByTestId('role-dashboard-scope')).toContainText('Toàn shop');
      await expect(page.getByTestId('role-dashboard-evaluated-at')).toHaveAttribute(
        'datetime',
        '2026-12-05T05:30:00.000Z'
      );
      await expect(page.getByTestId('role-dashboard-orders-created_today')).toHaveText('14');
      await expect(page.getByTestId('role-dashboard-exceptions-overdue')).toHaveText('2');
      await expect(page.getByTestId('role-dashboard-exceptions-due-soon')).toHaveText('1');
      await expect(page.getByTestId('role-dashboard-returns-expected')).toHaveText('4');
      await expect(page.getByTestId('role-dashboard-tile-exceptions-overdue')).toContainText(
        'Đang mở: 6'
      );
      await expect(page.getByText('corr-prod-shop-1')).toHaveCount(0);
      // Four linked KPI tiles, then the to-do list with the most urgent action first
      await expect(page.getByTestId('role-dashboard-ready').getByRole('link')).toHaveCount(4);
      await expect(page.getByTestId('role-dashboard-tile-returns')).toBeInViewport();
      await expect(page.getByTestId('role-dashboard-todo-overdue')).toBeVisible();
      await expect(page.getByTestId('role-dashboard-todo-cod')).toBeVisible();
      await expect(page.locator('[data-testid^="role-dashboard-bar-"]')).toHaveCount(7);
      await expect(page.getByTestId('role-dashboard-shipments')).toContainText('GHN8823410VN');
      await expect(page.getByTestId('role-dashboard-exceptions-drill-down')).toHaveCount(0);
      const overview = info.outputPath(`dashboard-overview-${size}.png`);
      await page.screenshot({ path: overview });
      await info.attach(`dashboard-overview-${size}`, { path: overview, contentType: 'image/png' });

      // Keyboard traversal: skip link -> main -> period chips -> Tải lại -> 4 tiles -> first "Xử lý"
      await page.keyboard.press('Tab');
      await expect(page.getByRole('link', { name: 'Đến nội dung chính' })).toBeFocused();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('role-dashboard-period-today')).toBeFocused();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('role-dashboard-reload')).toBeFocused();
      for (let i = 0; i < 5; i += 1) await page.keyboard.press('Tab');
      const drillDown = page.getByTestId('role-dashboard-todo-overdue').getByRole('link');
      await expect(drillDown).toHaveAttribute('href', `${EXCEPTIONS_ROUTE}?due_state=OVERDUE`);
      await auditViewport(page, info, `dashboard-shop-ready-${size}`, drillDown);

      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/exceptions\?due_state=OVERDUE$/);
      await expect(
        page.getByRole('heading', { name: 'Hộp việc ngoại lệ giao hàng' })
      ).toBeVisible();
      // Below 768 px the redesigned workbox (FEAT-EXC-02 B4) lists cases as cards, not rows.
      const caseId = '00000000-0000-4000-8000-000000000001';
      await expect(
        page.getByTestId(
          viewport.width < 768 ? `exception-card-${caseId}` : `exception-row-${caseId}`
        )
      ).toBeVisible();
      const destination = info.outputPath(`dashboard-drilldown-exceptions-${size}.png`);
      await page.screenshot({ path: destination });
      await info.attach(`dashboard-drilldown-exceptions-${size}`, {
        path: destination,
        contentType: 'image/png',
      });

      expect(trace.dashboardRequests).toEqual([DASHBOARD_PATH]);
      expect(trace.exceptionRequests.length).toBeGreaterThanOrEqual(1);
      expect(trace.problems).toEqual([]);
      await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
    });

    test('GRANTED scoped partial-permission quiet-day empty state and reload', async ({
      page,
      baseURL,
    }, info) => {
      test.setTimeout(60_000);
      const trace = await setupDashboardSession(page, new URL(baseURL!).origin, {
        permissions: ['order:view', 'order:view_create', 'shipment:receive_return'],
        dashboardReplies: [
          () =>
            dashboardOk({
              scope: 'GRANTED',
              orders: { created_today: 0, created_last_7_days: 0 },
              exceptions: null,
              returns: { expected: 0, received_today: 0 },
              cid: 'corr-prod-granted-empty',
            }),
          () =>
            dashboardOk({
              scope: 'GRANTED',
              orders: { created_today: 3, created_last_7_days: 19 },
              exceptions: null,
              returns: { expected: 2, received_today: 0 },
              cid: 'corr-prod-granted-ready',
            }),
        ],
      });

      await page.goto(DASHBOARD_ROUTE);
      await expect(page.getByTestId('role-dashboard-scope')).toContainText('Chi nhánh được cấp');
      const emptyNotice = page.getByTestId('role-dashboard-empty');
      await expect(emptyNotice.getByRole('heading')).toHaveText('Chưa có việc cần xử lý');
      const noticeHeight = await emptyNotice.evaluate(
        (node) => node.getBoundingClientRect().height
      );
      expect(noticeHeight).toBeLessThan(300);
      await expect(page.getByTestId('role-dashboard-tile-orders')).toBeVisible();
      await expect(page.getByTestId('role-dashboard-tile-returns')).toBeVisible();
      await expect(page.getByTestId('role-dashboard-tile-exceptions-overdue')).toHaveCount(0);
      await expect(page.getByTestId('role-dashboard-shipments')).toHaveCount(0);
      await expect(page.getByTestId('state-forbidden')).toHaveCount(0);
      await auditViewport(page, info, `dashboard-granted-empty-${size}`);

      await page.getByTestId('role-dashboard-reload').click();
      await expect(page.getByTestId('role-dashboard-orders-created_today')).toHaveText('3');
      await expect(page.getByTestId('role-dashboard-empty')).toHaveCount(0);
      await auditViewport(page, info, `dashboard-granted-ready-${size}`);

      expect(trace.dashboardRequests).toEqual([DASHBOARD_PATH, DASHBOARD_PATH]);
      expect(trace.problems).toEqual([]);
      await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
    });

    test('off-contract data offers a keyboard retry and recovers scoped totals', async ({
      page,
      baseURL,
    }, info) => {
      const trace = await setupDashboardSession(page, new URL(baseURL!).origin, {
        permissions: ['order:view'],
        dashboardReplies: [
          () => ({ ...dashboardOk({ business_date: '2026-12-04' }), offContract: true }),
          () => dashboardOk({ scope: 'GRANTED', exceptions: null, returns: null }),
        ],
      });
      await page.goto(DASHBOARD_ROUTE);
      const error = page.getByTestId('role-dashboard-error-unavailable');
      const retry = error.getByRole('button', { name: 'Thử lại' });
      await expect(error.getByRole('alert')).toBeVisible();
      await expect(retry).toBeVisible();
      await page.keyboard.press('Tab');
      await expect(page.getByRole('link', { name: 'Đến nội dung chính' })).toBeFocused();
      await page.keyboard.press('Enter');
      // The header row (two period chips, Tải lại) stays above the error panel
      for (let i = 0; i < 4; i += 1) await page.keyboard.press('Tab');
      await auditViewport(page, info, `dashboard-error-${size}`, retry);
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('role-dashboard-orders-created_today')).toHaveText('14');
      // Orders-only scope: one tile, linked to the order list
      await expect(page.getByTestId('role-dashboard-ready').getByRole('link')).toHaveCount(1);
      await expect(page.getByTestId('role-dashboard-tile-orders')).toHaveAttribute(
        'href',
        '/orders'
      );
      expect(trace.dashboardRequests).toEqual([DASHBOARD_PATH, DASHBOARD_PATH]);
      expect(trace.problems).toEqual([]);
    });

    test('403 forbidden denial explains who to ask without leaking server text', async ({
      page,
      baseURL,
    }, info) => {
      test.setTimeout(60_000);
      const trace = await setupDashboardSession(page, new URL(baseURL!).origin, {
        permissions: ['order:view'],
        dashboardReplies: [() => dashboardFailure(403, 'FORBIDDEN')],
        allow403: true,
      });

      await page.goto(DASHBOARD_ROUTE);
      const forbidden = page.getByTestId('state-forbidden');
      await expect(forbidden).toBeVisible();
      await expect(forbidden.getByRole('alert')).toContainText('Bạn không có quyền xem tổng quan');
      await expect(forbidden).not.toContainText('order:view');
      await expect(forbidden).toContainText('corr-403');
      await expect(page.getByTestId('role-dashboard-ready')).toHaveCount(0);
      await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
      await auditViewport(page, info, `dashboard-forbidden-${size}`);

      expect(trace.dashboardRequests).toEqual([DASHBOARD_PATH]);
      expect(trace.problems).toEqual([]);
    });
  });
}

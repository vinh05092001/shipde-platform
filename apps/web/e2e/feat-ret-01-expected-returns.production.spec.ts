import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import type { ExpectedReturn, ShipmentTracking } from '@shipde/contracts';

const ROUTE_PATH = '/returns/expected';
const SESSION_TOKEN = 'fixture-ret01-ui';
const SESSION_AUTH = `Bearer ${SESSION_TOKEN}`;
const REDACTED_SERVER_DETAIL = 'internal-returns-detail-do-not-render';
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const;

const CARRIER_CYCLE: readonly ExpectedReturn['carrier_code'][] = [
  'GHN',
  'VIETTEL_POST',
  'GHTK',
  'JT',
];

function makeExpectedReturn(index: number): ExpectedReturn {
  const n = index + 1;
  const suffix = String(n).padStart(12, '0');
  const carrier = CARRIER_CYCLE[index % CARRIER_CYCLE.length];
  const prefix = carrier === 'VIETTEL_POST' ? 'VTP' : carrier;
  if (n === 1) {
    return {
      shipment_id: `11111111-2222-4333-8444-${suffix}`,
      order_id: `22222222-3333-4444-8555-${suffix}`,
      order_code: 'DH-2026-1001',
      carrier_code: 'GHN',
      tracking_code: 'GHN84290001',
      current_status: 'RETURNING',
      warehouse_id: 'WH-HCM-01',
      branch_id: 'BR-HCM',
      returning_since: '2026-12-03T08:15:00.000Z',
      return_record_id: `33333333-4444-4555-8666-${suffix}`,
      expected_return_at: '2026-12-08T10:00:00.000Z',
    };
  }
  if (n === 2) {
    return {
      shipment_id: `11111111-2222-4333-8444-${suffix}`,
      order_id: `22222222-3333-4444-8555-${suffix}`,
      order_code: 'DH-2026-1002',
      carrier_code: 'VIETTEL_POST',
      tracking_code: 'VTP91020002',
      current_status: 'RETURNED',
      warehouse_id: null,
      branch_id: null,
      returning_since: null,
      return_record_id: null,
      expected_return_at: null,
    };
  }
  if (n === 21) {
    return {
      shipment_id: `11111111-2222-4333-8444-${suffix}`,
      order_id: `22222222-3333-4444-8555-${suffix}`,
      order_code: 'DH-2026-1021',
      carrier_code: 'GHTK',
      tracking_code: 'GHTK77300021',
      current_status: 'RETURNED',
      warehouse_id: 'WH-DAD-01',
      branch_id: 'BR-MT',
      returning_since: '2026-12-02T09:30:00.000Z',
      return_record_id: `33333333-4444-4555-8666-${suffix}`,
      expected_return_at: '2026-12-07T04:00:00.000Z',
    };
  }
  return {
    shipment_id: `11111111-2222-4333-8444-${suffix}`,
    order_id: `22222222-3333-4444-8555-${suffix}`,
    order_code: `DH-2026-${1000 + n}`,
    carrier_code: carrier,
    tracking_code: `${prefix}${String(8400000 + n)}`,
    current_status: n % 2 === 0 ? 'RETURNED' : 'RETURNING',
    warehouse_id: n % 2 === 0 ? 'WH-HN-02' : 'WH-HCM-01',
    branch_id: n % 2 === 0 ? 'BR-HN' : 'BR-HCM',
    returning_since: '2026-12-04T03:00:00.000Z',
    return_record_id: null,
    expected_return_at: '2026-12-09T08:00:00.000Z',
  };
}

const QUEUE_FIXTURE: readonly ExpectedReturn[] = Array.from({ length: 21 }, (_, idx) =>
  makeExpectedReturn(idx)
);
const FIRST_PARCEL = QUEUE_FIXTURE[0];
const TRACKING_PATH = `/shipments/${FIRST_PARCEL.shipment_id}/tracking`;

const FIRST_PARCEL_TRACKING: ShipmentTracking = {
  shipment_id: FIRST_PARCEL.shipment_id,
  order_id: FIRST_PARCEL.order_id,
  carrier_code: FIRST_PARCEL.carrier_code,
  tracking_code: FIRST_PARCEL.tracking_code,
  current_status: 'RETURNING',
  current_status_source: 'EVENT',
  current_status_at: '2026-12-03T08:15:00.000Z',
  recorded_status: 'RETURNING',
  freshness: {
    state: 'FRESH',
    last_received_at: '2026-12-03T08:16:00.000Z',
    stale_after_hours: 24,
  },
  events: [
    {
      id: '44444444-5555-4666-8777-888888880001',
      raw_status: 'return_transporting',
      normalized_status: 'RETURNING',
      occurred_at: '2026-12-03T08:15:00.000Z',
      received_at: '2026-12-03T08:16:00.000Z',
      source: 'WEBHOOK',
    },
  ],
  events_total: 1,
  events_truncated: false,
};

type QueueReply = {
  status?: number;
  correlationId: string;
  json: unknown;
};

async function installReadOnlyFixtures(
  page: Page,
  origin: string,
  answerQueue: (url: URL) => Promise<QueueReply>,
  expectedStatus: () => number | null = () => null
) {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const status = expectedStatus();
    if (
      status !== null &&
      message.location().url.includes('/api/v1/returns/expected') &&
      message.text().includes(String(status))
    ) {
      return;
    }
    problems.push(message.text());
  });

  await page.addInitScript((sessionVal) => {
    localStorage.setItem('shipde_token', sessionVal);
    localStorage.setItem(
      'shipde_user',
      JSON.stringify({
        id: 'operator-ret01',
        role: 'WAREHOUSE',
        full_name: 'Nguyễn Thị Minh Thư',
      })
    );
    localStorage.setItem(
      'shipde_merchant',
      JSON.stringify({ id: 'shop-ret01', name: 'Cửa hàng Thời Trang Minh Anh' })
    );
  }, SESSION_TOKEN);

  await page.route('**/*', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (!url.pathname.startsWith('/api/')) {
      if (url.origin === origin) return route.continue();
      if (url.origin === 'https://fonts.googleapis.com') {
        return route.fulfill({ contentType: 'text/css', body: '' });
      }
      problems.push(`Unexpected external ${req.method()} ${url.href}`);
      return route.abort();
    }

    const baseHeaders = {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, OPTIONS',
      'access-control-allow-headers': 'authorization, accept, x-request-id',
      'access-control-expose-headers': 'x-correlation-id',
    };
    if (req.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers: baseHeaders });
    }
    if (req.method() !== 'GET' || req.headers().authorization !== SESSION_AUTH) {
      problems.push(`Disallowed API call ${req.method()} ${url.pathname}`);
      return route.abort();
    }

    if (url.pathname === '/api/v1/me') {
      return route.fulfill({
        headers: baseHeaders,
        json: { data: { role: 'WAREHOUSE', custom_role_id: 'role-warehouse-ret01' } },
      });
    }
    if (url.pathname === '/api/v1/roles') {
      return route.fulfill({
        headers: baseHeaders,
        json: {
          data: {
            roles: [
              {
                id: 'role-warehouse-ret01',
                is_system: false,
                code: null,
                permissions: [
                  { code: 'shipment:receive_return' },
                  { code: 'shipment:track_exceptions' },
                ],
              },
            ],
          },
        },
      });
    }
    if (url.pathname === '/api/v1/returns/expected') {
      const reply = await answerQueue(url);
      return route.fulfill({
        status: reply.status ?? 200,
        headers: { ...baseHeaders, 'x-correlation-id': reply.correlationId },
        json: reply.json,
      });
    }
    if (url.pathname === `/api/v1/shipments/${FIRST_PARCEL.shipment_id}/tracking`) {
      return route.fulfill({
        headers: { ...baseHeaders, 'x-correlation-id': 'corr-ret01-trk' },
        json: {
          data: FIRST_PARCEL_TRACKING,
          meta: {
            correlation_id: 'corr-ret01-trk',
            evaluated_at: '2026-12-06T09:00:00.000Z',
          },
        },
      });
    }

    problems.push(`Unexpected API ${req.method()} ${url.pathname}`);
    return route.abort();
  });

  return problems;
}

async function captureAndAudit(
  page: Page,
  info: TestInfo,
  state: string,
  viewportWidth: number,
  focus?: Locator
) {
  if (focus) {
    await expect(focus).toBeFocused();
    await expect(focus).toBeInViewport();
    expect(await focus.evaluate((el) => el.matches(':focus-visible')), state).toBe(true);
  }

  const overflow = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll('#shell-content, main')]
      .filter((el) => el.scrollWidth > el.clientWidth)
      .map((el) => `${el.tagName}${el.id ? '#' + el.id : ''}:${el.scrollWidth}>${el.clientWidth}`)
  );
  expect(overflow, state).toEqual([]);

  const shotName = `${state}-${viewportWidth}`;
  const shotPath = info.outputPath(`${shotName}.png`);
  await page.screenshot({ path: shotPath, fullPage: true, animations: 'disabled' });
  await info.attach(shotName, { path: shotPath, contentType: 'image/png' });

  const audit = await new AxeBuilder({ page })
    .options({ preload: { assets: ['media'] } })
    .withTags(WCAG_TAGS)
    .analyze();
  await info.attach(`axe-${shotName}`, {
    body: JSON.stringify({ violations: audit.violations, incomplete: audit.incomplete }, null, 2),
    contentType: 'application/json',
  });
  const summary = audit.violations.map(
    ({ id, impact, help, nodes }) =>
      `${id} (${impact}): ${help} [${nodes.map((node) => node.target.join(' ')).join('; ')}]`
  );
  expect(summary, `${shotName}\n${summary.join('\n')}`).toEqual([]);
}

for (const viewport of VIEWPORTS) {
  test.describe(`FEAT-RET-01 /returns/expected production ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce' });

    test('loading, keyboard page-size filter, pagination and tracking/list link handoff', async ({
      page,
      baseURL,
    }, info) => {
      test.setTimeout(90_000);
      const origin = new URL(baseURL!).origin;
      let releaseInitial!: () => void;
      let holdFirst = true;
      const initialPending = new Promise<void>((resolve) => {
        releaseInitial = resolve;
      });
      const seenQueries: string[] = [];

      const problems = await installReadOnlyFixtures(page, origin, async (url) => {
        seenQueries.push(url.search);
        if (holdFirst) {
          holdFirst = false;
          await initialPending;
        }
        const pageNum = Number(url.searchParams.get('page') || '1');
        const pageSize = Number(url.searchParams.get('page_size') || '50');
        const slice = QUEUE_FIXTURE.slice((pageNum - 1) * pageSize, pageNum * pageSize);
        return {
          correlationId: `corr-ret01-p${pageNum}-s${pageSize}`,
          json: {
            data: slice,
            meta: {
              correlation_id: `corr-ret01-p${pageNum}-s${pageSize}`,
              page: pageNum,
              page_size: pageSize,
              total: QUEUE_FIXTURE.length,
            },
          },
        };
      });

      const response = await page.goto(ROUTE_PATH, { waitUntil: 'domcontentloaded' });
      expect(response?.ok(), 'GET /returns/expected').toBe(true);

      const pageSizeSelect = page.getByRole('combobox', { name: 'Hiển thị mỗi trang' });
      try {
        await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
        await expect(page.getByText(/SCR-RET-01/)).toHaveCount(0);
        await expect(
          page.getByRole('status').filter({ hasText: 'Đang tải danh sách kiện hoàn chờ nhập kho…' })
        ).toBeVisible();

        await page.keyboard.press('Tab');
        const skipLink = page.getByRole('link', { name: 'Đến nội dung chính' });
        await expect(skipLink).toBeFocused();
        await page.keyboard.press('Enter');
        await page.keyboard.press('Tab');
        await captureAndAudit(page, info, 'loading-select-focused', viewport.width, pageSizeSelect);
      } finally {
        releaseInitial();
      }

      await expect(page.getByTestId('expected-returns-summary')).toHaveText(
        'Trang 1/1 · 21 kiện chờ nhập hoàn'
      );
      const firstRow = page.getByTestId(`expected-return-${FIRST_PARCEL.shipment_id}`);
      const secondRow = page.getByTestId(`expected-return-${QUEUE_FIXTURE[1].shipment_id}`);
      await expect(firstRow).toContainText('Đang chuyển hoàn');
      await expect(firstRow).toContainText('WH-HCM-01 · BR-HCM');
      await expect(secondRow).toContainText('Hãng báo đã hoàn');
      await expect(secondRow).toContainText('Chưa gắn kho');

      const firstTrackLink = page.getByRole('link', {
        name: `Xem hành trình ${FIRST_PARCEL.tracking_code}`,
      });
      await expect(firstTrackLink).toHaveAttribute('href', TRACKING_PATH);
      await expect(firstTrackLink).toBeInViewport();
      if (viewport.width === 390) {
        for (const label of ['Mã đơn hàng', 'Hãng', 'Trạng thái hoàn', 'Kho / Chi nhánh']) {
          await expect(firstRow.getByText(label, { exact: true })).toBeInViewport();
        }
      } else {
        const table = page.getByRole('table', { name: 'Kiện hoàn chờ nhập kho' });
        for (const col of [
          'Mã vận đơn',
          'Mã đơn hàng',
          'Hãng',
          'Trạng thái hoàn',
          'Kho / Chi nhánh',
          'Bắt đầu hoàn',
          'Dự kiến về kho',
          'Thao tác',
        ]) {
          await expect(table.getByRole('columnheader', { name: col })).toBeVisible();
        }
      }

      // Change page-size filter from 50 -> 20 by keyboard without losing focus.
      await expect(pageSizeSelect).toBeFocused();
      await page.keyboard.press('ArrowUp');
      await expect(pageSizeSelect).toHaveValue('20');
      await expect(pageSizeSelect).toBeFocused();
      await expect(page.getByTestId('expected-returns-summary')).toHaveText(
        'Trang 1/2 · 21 kiện chờ nhập hoàn'
      );

      // Tab to Refresh, trigger keyboard refresh, and verify focus stays on the button.
      await page.keyboard.press('Tab');
      const refreshButton = page.getByRole('button', { name: 'Làm mới danh sách' });
      await expect(refreshButton).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(refreshButton).toBeFocused();
      await expect
        .poll(() => seenQueries)
        .toEqual(['?page=1&page_size=50', '?page=1&page_size=20', '?page=1&page_size=20']);
      await expect(firstTrackLink).toBeVisible();

      // Tab into the first row's tracking link and audit the populated queue state.
      await page.keyboard.press('Tab');
      await captureAndAudit(page, info, 'queue-row-link-focused', viewport.width, firstTrackLink);

      // Tab across remaining 19 row links on page 1 to reach 'Trang sau' (Trang trước is disabled).
      const nextButton = page.getByRole('button', { name: 'Trang sau' });
      for (let i = 0; i < 20; i += 1) {
        await page.keyboard.press('Tab');
      }
      await expect(nextButton).toBeFocused();
      await page.keyboard.press('Enter');

      await expect(page.getByTestId('expected-returns-summary')).toHaveText(
        'Trang 2/2 · 21 kiện chờ nhập hoàn'
      );
      await expect(page.getByText('GHTK77300021')).toBeVisible();

      // Traverse page 2 by keyboard to 'Trang trước' and return to page 1.
      await pageSizeSelect.focus();
      await page.keyboard.press('Tab');
      await expect(refreshButton).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(page.getByRole('link', { name: 'Xem hành trình GHTK77300021' })).toBeFocused();
      await page.keyboard.press('Tab');
      const prevButton = page.getByRole('button', { name: 'Trang trước' });
      await captureAndAudit(page, info, 'queue-page-2-prev-focused', viewport.width, prevButton);
      await page.keyboard.press('Enter');

      await expect(page.getByTestId('expected-returns-summary')).toHaveText(
        'Trang 1/2 · 21 kiện chờ nhập hoàn'
      );
      await expect(firstTrackLink).toBeVisible();

      // Follow the first row's tracking link by keyboard to the read-only tracking screen.
      await pageSizeSelect.focus();
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await expect(firstTrackLink).toBeFocused();
      await page.keyboard.press('Enter');

      await expect(page).toHaveURL(new RegExp(`${TRACKING_PATH}$`));
      await expect(page.getByRole('heading', { name: 'Hành trình vận đơn' })).toBeVisible();
      await expect(page.getByTestId('tracking-code')).toHaveText(FIRST_PARCEL.tracking_code);
      await expect(page.getByTestId('tracking-current')).toHaveText('Đang hoàn');
      await captureAndAudit(page, info, 'shipment-tracking-handoff', viewport.width);

      // Verify the shell navigation link back to /returns/expected works by keyboard at both widths.
      if (viewport.width === 390) {
        const navToggle = page.getByRole('button', { name: 'Mở điều hướng' });
        await navToggle.focus();
        await page.keyboard.press('Tab');
        await page.keyboard.press('Shift+Tab');
        await expect(navToggle).toBeFocused();
        await page.keyboard.press('Enter');
        const mobileDialog = page.getByRole('dialog', { name: 'Điều hướng ứng dụng' });
        await expect(mobileDialog).toBeVisible();
        const mobileExpectedLink = mobileDialog.getByRole('link', {
          name: 'Hàng hoàn chờ nhập kho',
        });
        for (
          let step = 0;
          step < 20 && !(await mobileExpectedLink.evaluate((el) => el === document.activeElement));
          step += 1
        ) {
          await page.keyboard.press('Tab');
        }
        await expect(mobileExpectedLink).toBeFocused();
        await page.keyboard.press('Enter');
      } else {
        await page.locator('.shell-sidebar .shell-brand').focus();
        const sidebarExpectedLink = page
          .locator('.shell-sidebar')
          .getByRole('link', { name: 'Hàng hoàn chờ nhập kho' });
        for (
          let step = 0;
          step < 20 && !(await sidebarExpectedLink.evaluate((el) => el === document.activeElement));
          step += 1
        ) {
          await page.keyboard.press('Tab');
        }
        await expect(sidebarExpectedLink).toBeFocused();
        await page.keyboard.press('Enter');
      }

      await expect(page).toHaveURL(/\/returns\/expected$/);
      await expect(page.getByTestId('expected-returns-summary')).toHaveText(
        'Trang 1/1 · 21 kiện chờ nhập hoàn'
      );
      expect(problems).toEqual([]);
    });

    test('retryable error recovery, empty queue, 403 forbidden link and 401 session end', async ({
      page,
      baseURL,
    }, info) => {
      test.setTimeout(90_000);
      const origin = new URL(baseURL!).origin;
      let mode: 'unavailable' | 'empty' | 'forbidden' | 'unauthorized' = 'unavailable';

      const problems = await installReadOnlyFixtures(
        page,
        origin,
        async (url) => {
          const pageNum = Number(url.searchParams.get('page') || '1');
          const pageSize = Number(url.searchParams.get('page_size') || '50');
          if (mode === 'unavailable') {
            return {
              status: 503,
              correlationId: 'corr-ret01-503',
              json: {
                error: {
                  code: 'SERVICE_UNAVAILABLE',
                  message: REDACTED_SERVER_DETAIL,
                  retryable: true,
                },
                meta: { correlation_id: 'corr-ret01-503' },
              },
            };
          }
          if (mode === 'forbidden') {
            return {
              status: 403,
              correlationId: 'corr-ret01-403',
              json: {
                error: { code: 'FORBIDDEN', message: REDACTED_SERVER_DETAIL },
                meta: { correlation_id: 'corr-ret01-403' },
              },
            };
          }
          if (mode === 'unauthorized') {
            return {
              status: 401,
              correlationId: 'corr-ret01-401',
              json: {
                error: {
                  code: 'SESSION_INVALID',
                  message: REDACTED_SERVER_DETAIL,
                  next_action: 'LOGIN',
                },
                meta: { correlation_id: 'corr-ret01-401' },
              },
            };
          }
          return {
            correlationId: 'corr-ret01-empty',
            json: {
              data: [],
              meta: {
                correlation_id: 'corr-ret01-empty',
                page: pageNum,
                page_size: pageSize,
                total: 0,
              },
            },
          };
        },
        () => {
          if (mode === 'unavailable') return 503;
          if (mode === 'forbidden') return 403;
          if (mode === 'unauthorized') return 401;
          return null;
        }
      );

      await page.goto(ROUTE_PATH);
      const errorPanel = page.getByTestId('state-error');
      await expect(errorPanel).toBeVisible();
      await expect(errorPanel).toContainText('corr-ret01-503');
      await expect(errorPanel).not.toContainText(REDACTED_SERVER_DETAIL);

      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      const retryButton = errorPanel.getByRole('button', { name: 'Thử lại' });
      await captureAndAudit(page, info, 'error-retry-focused', viewport.width, retryButton);

      mode = 'empty';
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('expected-returns-empty')).toBeVisible();
      await captureAndAudit(page, info, 'empty-queue', viewport.width);

      mode = 'forbidden';
      const refreshButton = page.getByRole('button', { name: 'Làm mới danh sách' });
      await refreshButton.focus();
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      await expect(refreshButton).toBeFocused();
      await page.keyboard.press('Enter');

      const forbiddenPanel = page.getByTestId('state-forbidden');
      await expect(forbiddenPanel).toBeVisible();
      await expect(forbiddenPanel).toContainText('corr-ret01-403');
      await expect(forbiddenPanel).not.toContainText(REDACTED_SERVER_DETAIL);
      await page.keyboard.press('Tab');
      const dashboardLink = forbiddenPanel.getByRole('link', { name: 'Về bảng điều khiển' });
      await expect(dashboardLink).toHaveAttribute('href', '/');
      await captureAndAudit(page, info, 'forbidden-link-focused', viewport.width, dashboardLink);

      mode = 'unauthorized';
      await page.keyboard.press('Shift+Tab');
      await expect(refreshButton).toBeFocused();
      await page.keyboard.press('Enter');

      const signedOut = page.getByTestId('signed-out');
      await expect(signedOut).toBeVisible();
      await expect(signedOut).toContainText('corr-ret01-401');
      await expect(signedOut).not.toContainText(REDACTED_SERVER_DETAIL);
      await page.keyboard.press('Tab');
      const signInLink = signedOut.getByRole('link', { name: 'Đăng nhập' });
      await expect(signInLink).toHaveAttribute('href', '/');
      await captureAndAudit(page, info, 'signed-out-link-focused', viewport.width, signInLink);

      expect(problems).toEqual([]);
    });
  });
}

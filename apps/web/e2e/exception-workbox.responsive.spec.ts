import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import type { ExceptionWorkItem } from '@shipde/contracts';
import { ME_BODY, rolesBody } from '../src/tests/exception-access-fixtures';

const ROUTE_PATH = '/exceptions';
const EVALUATED_AT = '2026-12-06T09:00:00.000Z';
const SECRET_LEAK = 'internal detail: relation exception_cases on db-host-7';
const OTHER_OWNER_ID = '22222222-2222-4222-8222-222222222222';
const WAREHOUSE_ID = '40000000-0000-4000-8000-000000000001';
const BRANCH_ID = '50000000-0000-4000-8000-000000000001';
const FIXTURE_TOKEN =
  'fixture.' + Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64url') + '.fixture';

test.use({ serviceWorkers: 'block' });
test.describe.configure({ mode: 'serial' });

function makeItem(n: number, over: Partial<ExceptionWorkItem> = {}): ExceptionWorkItem {
  return {
    id: `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    shipment_id: `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    tracking_code: `GHN88230${String(n).padStart(4, '0')}`,
    carrier_code: 'GHN',
    shipment_status: 'OUT_FOR_DELIVERY',
    exception_type: 'DELIVERY_FAIL',
    status: 'OPEN',
    cod_amount: 1_450_000,
    assigned_to: null,
    warehouse_id: WAREHOUSE_ID,
    branch_id: BRANCH_ID,
    priority_score: 92,
    deadline_at: '2026-12-06T07:30:00.000Z',
    due_state: 'OVERDUE',
    failed_attempts: 2,
    created_at: '2026-12-05T06:00:00.000Z',
    ...over,
  };
}

const DEFAULT_ITEMS: ExceptionWorkItem[] = [
  makeItem(1),
  makeItem(2, {
    tracking_code: 'VTP994102318',
    carrier_code: 'VIETTEL_POST',
    shipment_status: 'IN_TRANSIT',
    exception_type: 'STUCK_IN_TRANSIT',
    status: 'CONTACTING',
    cod_amount: 0,
    assigned_to: ME_BODY.data.id,
    branch_id: null,
    priority_score: 64,
    deadline_at: '2026-12-06T11:30:00.000Z',
    due_state: 'DUE_SOON',
    failed_attempts: 1,
    created_at: '2026-12-05T14:30:00.000Z',
  }),
  makeItem(3, {
    tracking_code: 'GHTK77120455',
    carrier_code: 'GHTK',
    shipment_status: 'PICKING',
    exception_type: 'PICKUP_DELAY',
    status: 'ASSIGNED',
    cod_amount: 320_000,
    assigned_to: OTHER_OWNER_ID,
    priority_score: 35,
    deadline_at: '2026-12-07T04:00:00.000Z',
    due_state: 'ON_TRACK',
    failed_attempts: 0,
    created_at: '2026-12-06T04:00:00.000Z',
  }),
];

const DELIVERY_FAIL_PAGE_1: ExceptionWorkItem[] = Array.from({ length: 50 }, (_, index) =>
  makeItem(index + 10, {
    due_state: index === 0 ? 'OVERDUE' : 'ON_TRACK',
    cod_amount: index === 0 ? 1_450_000 : 850_000,
    failed_attempts: index === 0 ? 3 : 1,
  })
);
const DELIVERY_FAIL_PAGE_2: ExceptionWorkItem[] = [
  makeItem(99, {
    tracking_code: 'GHN882300099',
    due_state: 'ON_TRACK',
    cod_amount: 600_000,
    failed_attempts: 1,
  }),
];

/** On-contract ExceptionSummaryResponse (FEAT-EXC-02 Slice A3) for the cards and tab counts. */
const SUMMARY = {
  data: {
    status_groups: { NEEDS_ACTION: 3, WAITING_REATTEMPT: 1, RESCUED: 4, RETURNS: 2, ALL: 10 },
    due_states: { OVERDUE: 1, DUE_SOON: 1, ON_TRACK: 1 },
    unassigned: 1,
    open_cod_total: 1_770_000,
  },
  meta: { correlation_id: 'corr-exc02-summary', evaluated_at: EVALUATED_AT },
};

interface SetupOptions {
  permissions?: string[];
  listStatus?: 401 | 403;
}

async function openExceptions(page: Page, baseURL: string, opts: SetupOptions = {}) {
  const origin = new URL(baseURL).origin;
  expect(new URL(origin).hostname).toBe('127.0.0.1');
  const permissions = opts.permissions ?? ['shipment:track_exceptions'];
  const problems: string[] = [];
  const listQueries: URL[] = [];

  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    if (opts.listStatus && message.text().includes(`status of ${opts.listStatus}`)) {
      return;
    }
    problems.push(`console: ${message.text()}`);
  });

  await page.addInitScript(
    ({ token, user, merchant }) => {
      localStorage.setItem('shipde_token', token);
      localStorage.setItem('shipde_user', JSON.stringify(user));
      localStorage.setItem('shipde_merchant', JSON.stringify(merchant));
    },
    {
      token: FIXTURE_TOKEN,
      user: {
        id: ME_BODY.data.id,
        role: ME_BODY.data.role,
        full_name: ME_BODY.data.full_name,
      },
      merchant: ME_BODY.data.merchant,
    }
  );

  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;

    if (!path.startsWith('/api/')) {
      if (url.origin === 'https://fonts.googleapis.com' && path === '/css2') {
        return route.fulfill({ contentType: 'text/css', body: '' });
      }
      if (url.origin === origin && path === '/favicon.ico') {
        return route.fulfill({ status: 204 });
      }
      if (
        url.origin === origin &&
        (path === ROUTE_PATH || path.startsWith('/_next/static/') || request.headers().rsc === '1')
      ) {
        return route.continue();
      }
      problems.push(`Unexpected ${request.method()} ${url.href}`);
      return route.abort();
    }

    const headers = {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET, OPTIONS',
      'access-control-allow-headers': 'authorization, accept',
      'access-control-expose-headers': 'x-correlation-id',
    };
    if (request.method() === 'OPTIONS') {
      return route.fulfill({ status: 204, headers });
    }
    if (
      request.method() === 'GET' &&
      request.headers().authorization === `Bearer ${FIXTURE_TOKEN}`
    ) {
      if (path === '/api/v1/me') {
        return route.fulfill({ headers, json: ME_BODY });
      }
      if (path === '/api/v1/roles') {
        return route.fulfill({ headers, json: rolesBody(permissions) });
      }
      if (path === '/api/v1/exceptions/summary') {
        return route.fulfill({ headers, json: SUMMARY });
      }
      if (path === '/api/v1/exceptions/assignees') {
        return route.fulfill({
          headers,
          json: {
            data: [
              { id: ME_BODY.data.id, display_name: ME_BODY.data.full_name },
              { id: OTHER_OWNER_ID, display_name: 'Nguyễn Thị Lan' },
            ],
            meta: { correlation_id: 'corr-exc02-assignees' },
          },
        });
      }
      if (path === '/api/v1/warehouses') {
        return route.fulfill({
          headers,
          json: { data: [{ id: WAREHOUSE_ID, name: 'Kho Hà Nội' }] },
        });
      }
      if (path === '/api/v1/exceptions') {
        listQueries.push(url);
        if (opts.listStatus === 403 || opts.listStatus === 401) {
          const code = opts.listStatus === 401 ? 'SESSION_INVALID' : 'FORBIDDEN';
          const correlationId = `corr-exc02-${opts.listStatus}`;
          return route.fulfill({
            status: opts.listStatus,
            headers: { ...headers, 'x-correlation-id': correlationId },
            json: {
              error: {
                code,
                message: SECRET_LEAK,
                retryable: false,
                next_action: opts.listStatus === 401 ? 'LOGIN' : 'NONE',
              },
              meta: { correlation_id: correlationId },
            },
          });
        }
        const pageNum = Number(url.searchParams.get('page') || '1');
        const type = url.searchParams.get('type');
        const carrier = url.searchParams.get('carrier_code');
        const codMin = url.searchParams.get('cod_min');
        const codMax = url.searchParams.get('cod_max');

        let data: ExceptionWorkItem[];
        if (carrier === 'JT') {
          data = [];
        } else if (type === 'DELIVERY_FAIL') {
          data = pageNum === 2 ? DELIVERY_FAIL_PAGE_2 : DELIVERY_FAIL_PAGE_1;
        } else {
          data = DEFAULT_ITEMS;
        }
        if (codMin !== null) {
          data = data.filter((row) => row.cod_amount >= Number(codMin));
        }
        if (codMax !== null) {
          data = data.filter((row) => row.cod_amount <= Number(codMax));
        }
        return route.fulfill({
          headers,
          json: {
            data,
            meta: {
              correlation_id: `corr-exc02-p${pageNum}`,
              page: pageNum,
              page_size: 50,
              evaluated_at: EVALUATED_AT,
            },
          },
        });
      }
    }

    problems.push(`Unexpected API ${request.method()} ${path}`);
    return route.abort();
  });

  await page.goto(ROUTE_PATH, { waitUntil: 'domcontentloaded' });
  return { listQueries, problems };
}

async function audit(page: Page, state: string) {
  const result = await new AxeBuilder({ page })
    .options({ preload: { assets: ['media'] } })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(
    result.violations.map(({ id, nodes }) => ({
      id,
      targets: nodes.map((node) => node.target),
    })),
    state
  ).toEqual([]);
}

async function capture(page: Page, info: TestInfo, state: string, focus?: Locator) {
  if (focus) {
    await expect(focus).toBeFocused();
    await expect(focus).toBeInViewport();
  }
  for (const surface of [
    page.locator('html'),
    page.locator('#shell-content'),
    page.getByRole('main'),
  ]) {
    if ((await surface.count()) > 0) {
      expect(await surface.first().evaluate((el) => el.scrollWidth - el.clientWidth), state).toBe(
        0
      );
    }
  }
  const name = `${state}-${page.viewportSize()!.width}`;
  const path = info.outputPath(`${name}.png`);
  await page.screenshot({ path, fullPage: true });
  await info.attach(name, { path, contentType: 'image/png' });
  await audit(page, name);
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test.describe(`FEAT-EXC-02 /exceptions production ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport });

    test('populated workbox, cards or table, filters, paging and empty state', async ({
      page,
      baseURL,
    }, info) => {
      test.setTimeout(90_000);
      const { listQueries, problems } = await openExceptions(page, baseURL!);

      await expect(
        page.getByRole('heading', { name: 'Hộp việc ngoại lệ giao hàng' })
      ).toBeVisible();
      // FEAT-EXC-02 B4: cases are table rows from 768px and cards below.
      const narrow = viewport.width < 768;
      const rowOf = (id: string) =>
        page.getByTestId(narrow ? `exception-card-${id}` : `exception-row-${id}`);
      const rows = () =>
        narrow
          ? page.getByTestId('exception-cards').locator(':scope > li')
          : page.getByTestId('exception-table').locator('tbody tr');
      const more = page.getByRole('button', { name: /^Thêm bộ lọc/ });
      const firstRow = rowOf(DEFAULT_ITEMS[0].id);
      await expect(firstRow).toContainText('Quá hạn');
      await expect(firstRow).toContainText('GHN882300001');
      await expect(firstRow).toContainText('1.450.000 ₫');
      await expect(rowOf(DEFAULT_ITEMS[1].id)).toContainText('VTP994102318');
      await expect(page.getByTestId('summary-value-cod')).toHaveText('1.770.000 ₫');
      await expect(page.getByRole('tab', { name: /^Cần xử lý/ })).toHaveAttribute(
        'aria-selected',
        'true'
      );
      await expect(page.getByRole('navigation', { name: 'Phân trang' })).toHaveCount(0);
      if (narrow) {
        await expect(page.getByTestId('exception-table-scroll')).toHaveCount(0);
      } else {
        const scrollRegion = page.getByTestId('exception-table-scroll');
        await expect(scrollRegion).toHaveAttribute('role', 'region');
        await expect(scrollRegion).toHaveAttribute(
          'aria-label',
          'Bảng hộp việc ngoại lệ giao hàng'
        );
        await expect(scrollRegion).toHaveAttribute('tabindex', '0');
      }
      await capture(page, info, 'workbox-populated');

      // Filter by type -> 50 rows on page 1 -> paginate to page 2 -> back to page 1.
      await page.getByLabel('Loại ngoại lệ', { exact: true }).selectOption('DELIVERY_FAIL');
      await expect(rows()).toHaveCount(50);
      expect(listQueries.at(-1)?.searchParams.get('type')).toBe('DELIVERY_FAIL');
      await page.getByRole('button', { name: 'Trang sau' }).click();
      await expect(rowOf(DELIVERY_FAIL_PAGE_2[0].id)).toBeVisible();
      await expect(page.getByText('Trang 2', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Trang trước' }).click();
      await expect(rows()).toHaveCount(50);

      // Each COD bound applies on Enter; an inverted range stays client-blocked.
      await more.click();
      await page.getByLabel('COD từ (₫)', { exact: true }).fill('1000000');
      await page.getByLabel('COD từ (₫)', { exact: true }).press('Enter');
      await page.getByLabel('COD đến (₫)', { exact: true }).fill('2000000');
      await page.getByLabel('COD đến (₫)', { exact: true }).press('Enter');
      await expect(rows()).toHaveCount(1);
      expect(listQueries.at(-1)?.searchParams.get('cod_min')).toBe('1000000');
      expect(listQueries.at(-1)?.searchParams.get('cod_max')).toBe('2000000');
      await expect(page).toHaveURL(
        /\/exceptions\?type=DELIVERY_FAIL&cod_min=1000000&cod_max=2000000$/
      );
      // One history entry per applied bound: two steps back is the unfiltered COD.
      await page.goBack();
      await expect(page).toHaveURL(/\/exceptions\?type=DELIVERY_FAIL&cod_min=1000000$/);
      await page.goBack();
      await expect(rows()).toHaveCount(50);
      await more.click();
      await expect(page.getByLabel('COD từ (₫)', { exact: true })).toHaveValue('');
      await page.goForward();
      await page.goForward();
      await expect(rows()).toHaveCount(1);
      await expect(page.getByLabel('COD từ (₫)', { exact: true })).toHaveValue('1000000');
      const beforeReload = listQueries.length;
      await page.reload();
      await expect(rows()).toHaveCount(1);
      await expect(page.getByLabel('COD từ (₫)', { exact: true })).toHaveValue('1000000');
      expect(listQueries.slice(beforeReload).map((query) => query.search)).toEqual([
        '?page=1&page_size=50&type=DELIVERY_FAIL&cod_min=1000000&cod_max=2000000',
      ]);
      await expect(page.getByTestId('exception-filter-chip-cod_min')).toHaveText(
        'COD từ (₫): 1.000.000'
      );
      await expect(page.getByTestId('exception-filter-chip-cod_max')).toHaveText(
        'COD đến (₫): 2.000.000'
      );
      await capture(page, info, 'workbox-filtered');

      const queryCountBeforeInvalid = listQueries.length;
      await page.getByLabel('COD từ (₫)', { exact: true }).fill('2500000');
      await page.getByLabel('COD từ (₫)', { exact: true }).press('Enter');
      await expect(page.getByLabel('COD đến (₫)', { exact: true })).toHaveAttribute(
        'aria-invalid',
        'true'
      );
      expect(listQueries).toHaveLength(queryCountBeforeInvalid);

      // Clear filters and trigger the empty filtered state (no list, no paging).
      await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click();
      await expect(firstRow).toBeVisible();
      await page.getByRole('combobox', { name: 'Hãng vận chuyển', exact: true }).selectOption('JT');
      await expect(page.getByTestId('state-empty')).toContainText(
        'Không có ngoại lệ nào khớp bộ lọc'
      );
      await expect(page.getByTestId('exception-table-scroll')).toHaveCount(0);
      await expect(page.getByRole('navigation', { name: 'Phân trang' })).toHaveCount(0);
      await capture(page, info, 'workbox-empty');
      expect(problems).toEqual([]);
    });

    test('RBAC missing permission denies without requesting /api/v1/exceptions', async ({
      page,
      baseURL,
    }, info) => {
      test.setTimeout(60_000);
      const { listQueries, problems } = await openExceptions(page, baseURL!, {
        permissions: ['order:view'],
      });
      await expect(page.getByTestId('state-forbidden')).toContainText('theo dõi ngoại lệ');
      await expect(page.getByTestId('exception-table')).toHaveCount(0);
      expect(listQueries).toHaveLength(0);
      await capture(page, info, 'workbox-rbac-denied');
      expect(problems).toEqual([]);
    });

    test('403 locks workbox without leaking server text', async ({ page, baseURL }, info) => {
      test.setTimeout(60_000);
      const denied = await openExceptions(page, baseURL!, { listStatus: 403 });
      const forbiddenPanel = page.getByTestId('state-forbidden');
      await expect(forbiddenPanel).toContainText('corr-exc02-403');
      await expect(page.getByText(SECRET_LEAK)).toHaveCount(0);
      await expect(page.getByTestId('exception-table')).toHaveCount(0);
      expect(denied.listQueries).toHaveLength(1);
      await capture(page, info, 'workbox-403-locked');
      expect(denied.problems).toEqual([]);
    });

    test('401 ends session cleanly without leaking server text', async ({
      page,
      baseURL,
    }, info) => {
      test.setTimeout(60_000);
      const expired = await openExceptions(page, baseURL!, { listStatus: 401 });
      await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
      await expect(page.getByTestId('signed-out')).toContainText('corr-exc02-401');
      await expect(page.getByText(SECRET_LEAK)).toHaveCount(0);
      expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
      await capture(page, info, 'workbox-401-signed-out');
      expect(expired.problems).toEqual([]);
    });
  });
}

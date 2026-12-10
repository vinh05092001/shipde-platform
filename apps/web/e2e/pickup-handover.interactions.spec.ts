import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Locator, type Page } from '@playwright/test';

// FEAT-PUP-02 Slice B (AC-PUP-02-08): the real handover page, AuthProvider and fetch decoding run in
// Chromium; only getPickupRequest, getPickupHandover and recordPickupHandover answers are stubbed
// through page.route (no app server, no database).
const ORIGIN = 'http://handover.test';
const REQUEST = '00000000-0000-4000-8000-0000000000a1';
const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const USER = '00000000-0000-4000-8000-0000000000f1';
const PATH = `/api/v1/pickup-requests/${REQUEST}`;
const SECRET = 'internal detail: relation pickup_handovers on db-host-7';

const pickup = {
  id: REQUEST,
  status: 'REQUESTED',
  carrier_account_id: '00000000-0000-4000-8000-0000000000c1',
  carrier_code: 'GHN',
  warehouse_id: '00000000-0000-4000-8000-0000000000d1',
  pickup_date: '2026-12-04',
  shift: 'MORNING',
  window_start: '2026-12-04T01:00:00.000Z',
  window_end: '2026-12-04T05:00:00.000Z',
  shipment_ids: [S1, S2],
  created_by: USER,
  created_at: '2026-12-03T10:00:00.000Z',
  cancelled_at: null,
  cancelled_by: null,
};
const partial = {
  id: '00000000-0000-4000-8000-0000000000b1',
  pickup_request_id: REQUEST,
  status: 'PARTIAL',
  expected_count: 2,
  handed_over_count: 1,
  missing_count: 1,
  items: [
    { shipment_id: S1, outcome: 'HANDED_OVER' },
    { shipment_id: S2, outcome: 'MISSING' },
  ],
  recorded_by: USER,
  recorded_at: '2026-12-04T02:00:00.000Z',
};
const ok = (status: number, data: object, correlation = `corr-${status}`) => ({
  status,
  contentType: 'application/json',
  headers: { 'x-correlation-id': correlation },
  body: JSON.stringify({ data, meta: { correlation_id: correlation } }),
});
const error = (status: number, code: string) => ({
  status,
  contentType: 'application/json',
  headers: { 'x-correlation-id': `corr-${status}` },
  body: JSON.stringify({
    error: { code, message: SECRET, retryable: false },
    meta: { correlation_id: `corr-${status}` },
  }),
});

let script: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { PickupHandoverPage } from './src/features/pickup-handover/PickupHandoverPage';
      import { AuthProvider } from './src/context/AuthContext';
      window.mountHandover = () => createRoot(document.getElementById('root')).render(
        <AuthProvider><PickupHandoverPage requestId="${REQUEST}" /></AuthProvider>);`,
      resolveDir: resolve(process.cwd()),
      loader: 'tsx',
    },
    plugins: [
      {
        name: 'next-navigation-stub',
        setup(stub: {
          onResolve: (o: object, f: () => object) => void;
          onLoad: (o: object, f: () => object) => void;
        }) {
          stub.onResolve({ filter: /^next\/navigation$/ }, () => ({
            path: 'nav',
            namespace: 'stub',
          }));
          stub.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: `export const usePathname = () => window.location.pathname;
            export const useSearchParams = () => new URLSearchParams(window.location.search);
            export const useRouter = () => ({ push() {}, replace() {}, prefetch() {} });`,
          }));
        },
      },
    ],
    bundle: true,
    write: false,
    platform: 'browser',
    define: {
      'process.env': '{}',
      'process.env.NODE_ENV': '"test"',
      'process.env.NEXT_PUBLIC_API_URL': `"${ORIGIN}"`,
    },
    tsconfig: resolve('tsconfig.json'),
  });
  script = bundle.outputFiles[0].text;
});

test.beforeEach(async ({ page }) => {
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Bàn giao lấy hàng</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Thủ kho' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'session-token');
  });
});

interface Answers {
  request?: () => object;
  handover?: (n: number) => object;
  record?: (n: number) => object;
}

const mount = async (page: Page) => {
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountHandover: () => void }).mountHandover());
};

/** Routes the three operations, mounts the page and records each handover POST's key and body. */
async function serve(page: Page, answers: Answers) {
  const sent: { key: string | undefined; body: unknown }[] = [];
  let reads = 0;
  await page.route(`${ORIGIN}${PATH}`, async (route) => {
    expect(route.request().method()).toBe('GET');
    expect(route.request().headers().authorization).toBe('Bearer session-token');
    await route.fulfill((answers.request ?? (() => ok(200, pickup)))());
  });
  await page.route(`${ORIGIN}${PATH}/handover`, async (route) => {
    const req = route.request();
    expect(req.headers().authorization).toBe('Bearer session-token');
    if (req.method() === 'GET') {
      reads += 1;
      return route.fulfill((answers.handover ?? (() => error(404, 'RESOURCE_NOT_FOUND')))(reads));
    }
    expect(req.method()).toBe('POST');
    sent.push({ key: req.headers()['idempotency-key'], body: req.postDataJSON() });
    await route.fulfill((answers.record ?? (() => ok(201, partial)))(sent.length));
  });
  await mount(page);
  return sent;
}

async function expectLookup(panel: Locator, value: string) {
  const reference = panel.getByText(value, { exact: true });
  await expect(reference).toHaveCount(1);
  await expect(reference).toBeHidden();
  await panel.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(reference).toBeVisible();
}

async function confirmFirst(page: Page) {
  await page.getByLabel('Kiện 1', { exact: true }).check();
  await page.getByTestId('handover-open').click();
  await expect(page.getByTestId('handover-dialog-counts')).toContainText('Giao cho tài xế: 1');
  await page.getByRole('button', { name: 'Xác nhận bàn giao' }).dblclick();
}

test('the keeper ticks parcels, confirms once and sees expected against handed over from the API', async ({
  page,
}) => {
  const sent = await serve(page, {});
  await expect(page.getByTestId('handover-request')).toContainText('GHN');
  const checklist = page.getByTestId('handover-checklist');
  await expect(checklist.getByRole('checkbox')).toHaveCount(2);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Bàn giao lấy hàng');
  await expectLookup(checklist.getByRole('listitem').filter({ hasText: 'Kiện 1' }), S1);
  await page.getByTestId('handover-open').click();
  await expect(page.getByTestId('handover-dialog-counts')).toContainText('Không giao: 2');
  await page.getByRole('button', { name: 'Quay lại' }).click();
  await expect(page.getByTestId('handover-dialog')).toHaveCount(0);
  expect(sent).toHaveLength(0);
  await confirmFirst(page);
  const result = page.getByTestId('handover-partial');
  await expect(result).toContainText('Bàn giao thiếu');
  await expectLookup(result.getByRole('status'), 'corr-201');
  const counts = page.getByTestId('handover-counts');
  await expect(counts.getByRole('group', { name: 'Dự kiến: 2' })).toBeVisible();
  await expect(counts.getByRole('group', { name: 'Đã giao: 1' })).toBeVisible();
  await expect(counts.getByRole('group', { name: 'Không giao: 1' })).toBeVisible();
  const items = page.getByTestId('handover-item');
  await expect(items).toHaveCount(2);
  const first = items.filter({ hasText: 'Kiện 1' });
  await expect(first).toContainText('Đã giao cho tài xế');
  await expectLookup(first, S1);
  await expect(page.getByTestId('handover-checklist')).toHaveCount(0);
  expect(sent).toHaveLength(1);
  expect(sent[0].body).toEqual({ handed_over_shipment_ids: [S1] });
  expect(sent[0].key).toMatch(/^web-handover-[0-9a-f]{32}$/);
  expect(await new AxeBuilder({ page }).analyze().then((r) => r.violations)).toEqual([]);
});

test('a recorded handover is shown as stored, with no checklist and nothing sent', async ({
  page,
}) => {
  const sent = await serve(page, { handover: () => ok(200, partial, 'corr-read') });
  await expectLookup(page.getByTestId('handover-partial').getByRole('status'), 'corr-read');
  await expect(page.getByTestId('handover-open')).toHaveCount(0);
  expect(sent).toHaveLength(0);
});

test('an unknown outcome is retried with the same key and body, never as a second handover', async ({
  page,
}) => {
  const sent = await serve(page, {
    record: (n) => (n === 1 ? error(500, 'INTERNAL_ERROR') : ok(201, partial, 'corr-2')),
  });
  await confirmFirst(page);
  await expect(page.getByTestId('handover-unavailable')).toBeVisible();
  await expect(page.getByTestId('handover-unavailable')).not.toContainText(SECRET);
  await expect(page.getByTestId('handover-open')).toHaveCount(0);
  await page.reload();
  await mount(page);
  await expect(page.getByTestId('handover-held')).toBeVisible();
  await expect(page.getByLabel('Kiện 1', { exact: true })).toBeChecked();
  await page.getByTestId('handover-retry').click();
  await expectLookup(page.getByTestId('handover-partial').getByRole('status'), 'corr-2');
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
});

test('a handover before the pickup date says so and records nothing', async ({ page }) => {
  await serve(page, { record: () => error(409, 'PICKUP_NOT_DUE') });
  await confirmFirst(page);
  const state = page.getByTestId('handover-pickup-not-due');
  await expect(state).toContainText('Chưa tới ngày lấy hàng');
  await expectLookup(state, 'corr-409');
  await expect(state).not.toContainText(SECRET);
  await expect(page.getByTestId('handover-open')).toBeEnabled();
});

test('a role without shipment:print_handover gets the dedicated forbidden state', async ({
  page,
}) => {
  await serve(page, { request: () => error(403, 'PERMISSION_DENIED') });
  const state = page.getByTestId('state-forbidden');
  await expect(state).toContainText('Cần quyền in và bàn giao vận đơn');
  await expect(state).not.toContainText('shipment:print_handover');
  await expectLookup(state, 'corr-403');
  await expect(state).not.toContainText(SECRET);
});

test('a foreign or unknown request is not found', async ({ page }) => {
  await serve(page, { request: () => error(404, 'RESOURCE_NOT_FOUND') });
  await expect(page.getByTestId('handover-not-found')).toContainText(
    'Không tìm thấy yêu cầu lấy hàng'
  );
  await expect(page.getByTestId('handover-panel')).toHaveCount(0);
});

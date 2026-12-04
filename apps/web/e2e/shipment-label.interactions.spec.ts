import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page, type Route } from '@playwright/test';

// FEAT-LBL-01 Slice B (D9): the real SCR-LABEL-01 screen, AuthProvider and fetch decoding run in
// Chromium; only getShipmentLabel answers are stubbed (no app server, no database). The screen sits
// in a shell that swaps wrapped and bare children on the token, as AppShell does.
const ORIGIN = 'http://label.test';
const SHIPMENT = '00000000-0000-4000-8000-000000000001';
const PATH = `/api/v1/shipments/${SHIPMENT}/label`;
const SECRET = 'internal detail: relation orders on db-host-7';

const label = (extra: object = {}) => ({
  shipment_id: SHIPMENT,
  order_id: '00000000-0000-4000-8000-000000000002',
  order_code: 'DH-1001',
  carrier_code: 'GHN',
  tracking_code: 'GHNLM8X2K9',
  status: 'PICKING',
  source: 'SHIPDE_NORMALIZED',
  barcode: { symbology: 'CODE128', value: 'GHNLM8X2K9' },
  sender: {
    name: 'Kho Quận 7',
    contact_name: 'Chị Lan',
    phone: '0281234567',
    address_line: '12 Nguyễn Thị Thập',
    ward: null,
    district: 'Quận 7',
    province: 'TP. Hồ Chí Minh',
  },
  recipient: {
    name: 'Anh Minh',
    phone: '091****678',
    phone_masked: true,
    address_line: '5 Lê Lợi',
    ward: 'Phường Bến Nghé',
    district: null,
    province: 'TP. Hồ Chí Minh',
  },
  cod_amount: 1250000,
  declared_weight_g: 1250,
  shipment_created_at: '2026-12-03T01:00:00Z',
  ...extra,
});
const ok = (data: object = label(), correlation = 'corr-200') => ({
  status: 200,
  headers: { 'Cache-Control': 'private, no-store', 'x-correlation-id': correlation },
  json: { data, meta: { correlation_id: correlation, generated_at: '2026-12-03T03:00:00Z' } },
});
/** A failure whose body never parses: the screen must decide on the status line alone. */
const failure = (status: number) => ({
  status,
  headers: { 'x-correlation-id': `corr-${status}` },
  contentType: 'application/json',
  body: `{"error":{"code":"X","message":"${SECRET}"`,
});
const noLabel = (field: string, code: string) => ({
  status: 409,
  headers: { 'x-correlation-id': 'corr-h409' },
  json: {
    error: {
      code: 'LABEL_NOT_AVAILABLE',
      message: SECRET,
      retryable: false,
      fields: [{ field, code, message: SECRET }],
    },
    meta: { correlation_id: 'corr-409' },
  },
});

let script: string;
const problems = new WeakMap<Page, { list: string[]; allowed: number[]; aborts: boolean }>();
const allow = (page: Page, ...statuses: number[]) => problems.get(page)!.allowed.push(...statuses);
const allowAbort = (page: Page) => {
  problems.get(page)!.aborts = true;
};

test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { ShipmentLabelScreen } from './src/features/labels/ShipmentLabelScreen';
      import { AuthProvider, useAuth } from './src/context/AuthContext';
      function Shell({ children }) {
        const { token } = useAuth();
        return token ? <div data-testid="shell-wrapped">{children}</div> : <>{children}</>;
      }
      window.mountLabel = () => createRoot(document.getElementById('root')).render(
        <AuthProvider><Shell><ShipmentLabelScreen shipmentId="${SHIPMENT}" /></Shell></AuthProvider>);`,
      resolveDir: resolve(process.cwd()),
      loader: 'tsx',
    },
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
  const state = { list: [] as string[], allowed: [] as number[], aborts: false };
  problems.set(page, state);
  page.on('pageerror', (e) => state.list.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
      state.list.push(`console: ${m.text()}`);
  });
  page.on('request', (r) => {
    if (new URL(r.url()).origin !== ORIGIN) state.list.push(`foreign: ${r.url()}`);
  });
  page.on('requestfailed', (r) => {
    if (!(state.aborts && r.failure()?.errorText === 'net::ERR_ABORTED'))
      state.list.push(`failed: ${r.url()}`);
  });
  page.on('response', (r) => {
    if (r.status() >= 400 && !state.allowed.includes(r.status()))
      state.list.push(`HTTP ${r.status()}: ${r.url()}`);
  });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>In nhãn vận đơn</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Kho' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'session-token');
  });
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)!.list).toEqual([]);
});

/** Routes getShipmentLabel, mounts the screen and counts requests; `answer` may hold the route. */
async function serve(page: Page, answer: (n: number, route: Route) => unknown) {
  const seen = { count: 0 };
  await page.route(`${ORIGIN}${PATH}`, async (route) => {
    seen.count += 1;
    expect(route.request().method()).toBe('GET');
    expect(route.request().headers().authorization).toBe('Bearer session-token');
    const reply = await answer(seen.count, route);
    if (reply) await route.fulfill(reply as Parameters<Route['fulfill']>[0]).catch(() => {});
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountLabel: () => void }).mountLabel());
  return seen;
}

test('AC-LBL-01-06: loading, then the label; print opens the dialog; reload keeps it shown', async ({
  page,
}) => {
  let release: () => void = () => {};
  const held = new Promise<void>((done) => (release = done));
  const seen = await serve(page, async (n) => {
    if (n !== 1) await held;
    return n === 1 ? ok() : ok(label({ cod_amount: 0 }), 'corr-2');
  });
  await expect(page.getByTestId('label-carrier')).toHaveText('GHN');
  await expect(page.getByTestId('label-code')).toHaveText('GHNLM8X2K9');
  await expect(page.getByTestId('label-barcode').locator('rect')).toHaveCount(12 * 3 + 4);
  await expect(page.getByTestId('label-sender')).toContainText('Kho Quận 7 · Chị Lan');
  await expect(page.getByTestId('label-sender')).toContainText(
    '12 Nguyễn Thị Thập, Quận 7, TP. Hồ Chí Minh'
  );
  await expect(page.getByTestId('label-recipient')).toContainText('091****678(số đã ẩn)');
  await expect(page.getByTestId('label-recipient')).toContainText(
    '5 Lê Lợi, Phường Bến Nghé, TP. Hồ Chí Minh'
  );
  await expect(page.getByTestId('label-cod')).toHaveText('1.250.000 ₫');
  await expect(page.getByTestId('label-weight')).toHaveText('1.250 g');
  await expect(page.getByTestId('label-order')).toHaveText('DH-1001');
  await expect(page.getByTestId('label-created')).toHaveText('08:00 03/12/2026');
  await expect(page.getByText('corr-200')).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.evaluate(() => {
    (window as unknown as { printed: number }).printed = 0;
    window.print = () => void (window as unknown as { printed: number }).printed++;
  });
  // FEAT-LBL-02 D7.4: the print is recorded first; the dialog opens on the recorded answer.
  await page.route(`${ORIGIN}/api/v1/shipments/labels/print`, (route) =>
    route.fulfill({
      status: 200,
      json: {
        data: {
          items: [
            {
              shipment_id: SHIPMENT,
              print_number: 1,
              reprint: false,
              paper_size: 'A6',
              paper_size_source: 'WAREHOUSE',
              dpi: 203,
              printer_name: null,
              label: label(),
            },
          ],
        },
        meta: { correlation_id: 'corr-print', printed_at: '2026-12-03T03:00:00Z' },
      },
    })
  );
  await page.getByTestId('label-print').click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { printed: number }).printed))
    .toBe(1);
  // Only the label sheet is visible to the printer.
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('heading', { name: 'In nhãn vận đơn' })).toBeHidden();
  await expect(page.getByTestId('label-print')).toBeHidden();
  await expect(page.getByTestId('label-code')).toBeVisible();
  await page.emulateMedia({ media: 'screen' });

  const reload = page.getByTestId('label-reload');
  await reload.click();
  await expect(reload).toBeDisabled();
  await expect(page.getByTestId('label-print')).toBeDisabled();
  await expect(page.getByTestId('label-cod')).toHaveText('1.250.000 ₫');
  release();
  await expect(page.getByTestId('label-cod')).toHaveText('Không thu hộ');
  expect(seen.count).toBe(2);
});

for (const [field, code, text] of [
  ['status', 'NOT_CREATED', 'chưa được tạo với hãng'],
  ['status', 'CANCELLED', 'Nhãn cũ không còn dùng được'],
  ['warehouse_id', 'MISSING_SENDER', 'chưa gắn kho lấy hàng'],
  ['status', 'SOMETHING_ELSE', 'hiện không có nhãn để in'],
] as const) {
  test(`AC-LBL-01-07: 409 ${code} is the no-label state with neither print nor retry`, async ({
    page,
  }) => {
    allow(page, 409);
    await serve(page, () => noLabel(field, code));
    const panel = page.getByTestId('label-none');
    await expect(panel).toContainText('Không có nhãn để in');
    await expect(panel).toContainText(text);
    await expect(panel).toContainText('corr-409');
    await expect(page.getByText(SECRET)).toHaveCount(0);
    await expect(page.getByRole('button')).toHaveCount(0);
    await expect(page.getByTestId('label-sheet')).toHaveCount(0);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
}

for (const [status, testId, title] of [
  [403, 'label-forbidden', 'Bạn không có quyền in nhãn vận đơn (403)'],
  [404, 'label-not_found', 'Không tìm thấy vận đơn'],
] as const) {
  test(`AC-LBL-01-08: ${status} from the status line alone, with no retry`, async ({ page }) => {
    allow(page, status);
    await serve(page, () => failure(status));
    const panel = page.getByTestId(testId);
    await expect(panel).toContainText(title);
    await expect(panel).toContainText(`corr-${status}`);
    await expect(page.getByText(SECRET)).toHaveCount(0);
    await expect(page.getByRole('button')).toHaveCount(0);
  });
}

test('AC-LBL-01-08: 401 signs out the session that asked and keeps its lookup code', async ({
  page,
}) => {
  allow(page, 401);
  allowAbort(page);
  await serve(page, () => failure(401));
  const panel = page.getByTestId('label-session');
  await expect(panel).toContainText('Phiên đăng nhập không còn hiệu lực');
  await expect(page.getByTestId('shell-wrapped')).toHaveCount(0);
  await expect(panel).toContainText('corr-401');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  await expect(panel.getByRole('link', { name: 'Đăng nhập lại' })).toHaveAttribute('href', '/');
});

test('AC-LBL-01-08: an answer for a session replaced in another tab shows nothing from it', async ({
  page,
}) => {
  allow(page, 401);
  let release: () => void = () => {};
  const held = new Promise<void>((done) => (release = done));
  await serve(page, async () => {
    await held;
    return failure(401);
  });
  await expect(page.getByTestId('label-loading')).toBeVisible();
  await page.evaluate(() => localStorage.setItem('shipde_token', 'newer-token'));
  release();
  const panel = page.getByTestId('label-session_changed');
  await expect(panel).toContainText('Phiên đăng nhập đã thay đổi ở tab khác');
  await expect(panel).not.toContainText('corr-401');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-token');
});

test('AC-LBL-01-08: 5xx and off-contract answers show an error with retry', async ({ page }) => {
  allow(page, 503);
  allowAbort(page);
  const seen = await serve(page, (n) =>
    n === 1
      ? failure(503)
      : n === 2
        ? ok(label({ barcode: { symbology: 'CODE128', value: 'OTHER1' } }))
        : ok()
  );
  const panel = page.getByTestId('label-unavailable');
  await expect(panel).toContainText('Không tải được nhãn vận đơn');
  await expect(panel).toContainText('corr-503');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await panel.getByRole('button', { name: 'Thử lại' }).click();
  await expect(panel).toContainText('corr-200');
  await expect(page.getByTestId('label-sheet')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('label-code')).toHaveText('GHNLM8X2K9');
  expect(seen.count).toBe(3);
});

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page, type Route } from '@playwright/test';

// FEAT-LBL-02 Slice B (D7): the real label screens, AuthProvider and fetch decoding run in Chromium;
// only getShipmentLabel and printShipmentLabels answers are stubbed (no app server, no database).
const ORIGIN = 'http://label-print.test';
const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const PRINT = `${ORIGIN}/api/v1/shipments/labels/print`;
const SECRET = 'internal detail: relation orders on db-host-7';

const label = (id: string) => ({
  shipment_id: id,
  order_id: '00000000-0000-4000-8000-000000000002',
  order_code: 'DH-1001',
  carrier_code: 'GHN',
  tracking_code: id === A ? 'GHNA1' : 'GHNB2',
  status: 'PICKING',
  source: 'SHIPDE_NORMALIZED',
  barcode: { symbology: 'CODE128', value: id === A ? 'GHNA1' : 'GHNB2' },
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
});
const item = (id: string, n: number, paper = 'A5') => ({
  shipment_id: id,
  print_number: n,
  reprint: n > 1,
  paper_size: paper,
  paper_size_source: 'REQUEST',
  dpi: 300,
  printer_name: 'Zebra kho 7',
  label: label(id),
});
const printed = (items: object[]) => ({
  status: 200,
  json: {
    data: { items },
    meta: { correlation_id: 'corr-print', printed_at: '2026-12-04T03:00:00Z' },
  },
});
const refusal = (status: number, code: string, field?: string, fieldCode = 'X') => ({
  status,
  json: {
    error: {
      code,
      message: SECRET,
      retryable: code === 'PRINT_IN_PROGRESS',
      ...(field && { fields: [{ field, code: fieldCode, message: SECRET }] }),
    },
    meta: { correlation_id: `corr-${code}` },
  },
});

let script: string;
let css: string;
const problems = new WeakMap<Page, { list: string[]; allowed: number[] }>();

test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { ShipmentLabelScreen } from './src/features/labels/ShipmentLabelScreen';
      import BulkLabelPrintRoute from './src/app/shipments/labels/page';
      import { ShellTargets } from './src/components/shell/AppShell';
      import { getNavigation } from './src/components/shell/navigation';
      import { AuthProvider } from './src/context/AuthContext';
      window.mountSingle = () => createRoot(document.getElementById('root')).render(
        <AuthProvider><ShipmentLabelScreen shipmentId="${A}" /></AuthProvider>);
      window.mountBulk = async (raw, grants) => {
        const screen = await BulkLabelPrintRoute({ searchParams: Promise.resolve({ ids: raw }) });
        createRoot(document.getElementById('root')).render(<AuthProvider>
          <ShellTargets.Provider value={getNavigation(grants)}>{screen}</ShellTargets.Provider>
        </AuthProvider>);
      };`,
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
  const from = resolve('src/app/globals.css');
  const tailwind = require('@tailwindcss/postcss');
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  const source = readFileSync(from, 'utf8').replace(/^@import url\([^)]*\);/m, '');
  css = (await postcss([tailwind({ base: process.cwd() })]).process(source, { from })).css;
});

test.beforeEach(async ({ page }) => {
  const state = { list: [] as string[], allowed: [] as number[] };
  problems.set(page, state);
  await page.route('**/*', (route) => {
    state.list.push(`unexpected: ${route.request().method()} ${route.request().url()}`);
    return route.abort();
  });
  page.on('pageerror', (e) => state.list.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
      state.list.push(`console: ${m.text()}`);
  });
  page.on('requestfailed', (r) => state.list.push(`failed: ${r.url()}`));
  page.on('response', (r) => {
    if (r.status() >= 400 && !state.allowed.includes(r.status()))
      state.list.push(`HTTP ${r.status()}: ${r.url()}`);
  });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>In nhãn</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Kho' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'session-token');
    (window as unknown as { printed: number }).printed = 0;
    window.print = () => void (window as unknown as { printed: number }).printed++;
  });
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)!.list).toEqual([]);
});

const printCount = (page: Page) =>
  page.evaluate(() => (window as unknown as { printed: number }).printed);

/** Routes printShipmentLabels; `answer` gets the request number and the decoded body. */
async function servePrint(page: Page, answer: (n: number, body: unknown) => object) {
  const bodies: unknown[] = [];
  await page.route(PRINT, async (route: Route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().headers().authorization).toBe('Bearer session-token');
    const body: unknown = route.request().postDataJSON();
    bodies.push(body);
    await route.fulfill(answer(bodies.length, body) as Parameters<Route['fulfill']>[0]);
  });
  return bodies;
}

async function mount(
  page: Page,
  screen: 'single' | 'bulk',
  raw?: string,
  grants = ['shipment:print_handover', 'order:view']
) {
  await page.addScriptTag({ content: script });
  await page.evaluate(
    ([which, ids, permissions]) =>
      which === 'single'
        ? (window as unknown as { mountSingle: () => void }).mountSingle()
        : (
            window as unknown as {
              mountBulk: (raw: string | undefined, grants: string[]) => Promise<void>;
            }
          ).mountBulk(ids, permissions),
    [screen, raw, grants] as const
  );
}

test('AC-LBL-02-06: each "In nhãn" records a print first; the second is a reprint', async ({
  page,
}) => {
  await page.route(`${ORIGIN}/api/v1/shipments/${A}/label`, (route) =>
    route.fulfill({
      status: 200,
      json: {
        data: label(A),
        meta: { correlation_id: 'corr-200', generated_at: '2026-12-03T03:00:00Z' },
      },
    })
  );
  const bodies = await servePrint(page, (n) => printed([item(A, n)]));
  await mount(page, 'single');
  await expect(page.getByTestId('label-code')).toHaveText('GHNA1');
  await page.getByTestId('label-paper').selectOption('A5');
  await page.getByTestId('label-print').click();
  await expect(page.getByTestId('label-print-number')).toHaveText('Lần in 1');
  await expect(page.getByTestId('label-reprint')).toHaveCount(0);
  await expect(page.getByTestId('label-printed')).toContainText('Máy in của kho: Zebra kho 7');
  expect(await printCount(page)).toBe(1);
  await page.getByTestId('label-print').click();
  await expect(page.getByTestId('label-print-number')).toHaveText('Lần in 2');
  await expect(page.getByTestId('label-reprint')).toBeVisible();
  expect(await printCount(page)).toBe(2);
  expect(bodies).toEqual([
    { shipment_ids: [A], paper_size: 'A5' },
    { shipment_ids: [A], paper_size: 'A5' },
  ]);
  // Reopening the dialog records nothing.
  await page.getByTestId('label-print-again').click();
  expect([await printCount(page), bodies.length]).toEqual([3, 2]);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('AC-LBL-02-07: bulk print sends the de-duplicated ids once and prints every label', async ({
  page,
}) => {
  const bodies = await servePrint(page, () => printed([item(A, 1, 'A6'), item(B, 3, 'A5')]));
  await mount(page, 'bulk', `${A},${B},${A}`);
  await expect(page.getByTestId('label-bulk-count')).toHaveText('Đã chọn 2 vận đơn');
  expect(bodies).toEqual([]);
  expect(await printCount(page)).toBe(0);
  await page.getByTestId('label-print').click();
  await expect(page.getByTestId('label-printed')).toHaveCount(2);
  await expect(page.getByTestId('label-printed').nth(1)).toContainText('Lần in 3');
  await expect(page.getByTestId('label-reprint')).toHaveCount(1);
  expect(bodies).toEqual([{ shipment_ids: [A, B] }]);
  expect(await printCount(page)).toBe(1);
  const sheets = page.getByTestId('label-batch').getByTestId('label-sheet');
  await expect(sheets).toHaveCount(2);
  await expect(sheets.first()).toBeHidden();
  // Only the batch is visible to the printer, one label per page.
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('heading', { name: 'In nhãn hàng loạt' })).toBeHidden();
  await expect(sheets.nth(1)).toBeVisible();
  await page.emulateMedia({ media: 'screen' });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

for (const [width, height, raw] of [
  [1440, 900, undefined],
  [390, 844, ''],
] as const) {
  test(`empty selection at ${width}x${height} offers the shipment list by keyboard`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height });
    await mount(page, 'bulk', raw);
    await page.addStyleTag({ content: css });
    await expect(page.getByRole('heading', { name: 'Chưa chọn vận đơn' })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(page.getByTestId('label-print')).toHaveCount(0);
    expect(await printCount(page)).toBe(0);
    const link = page.getByRole('link', { name: 'Mở danh sách vận đơn' });
    await expect(link).toHaveAttribute('href', '/?view=shipments');
    await page.keyboard.press('Tab');
    await expect(link).toBeFocused();
    expect(await link.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.screenshot({ path: info.outputPath(`labels-empty-${width}x${height}.png`) });
    await page.route(`${ORIGIN}/?view=shipments`, (route) =>
      route.fulfill({ contentType: 'text/html', body: '' })
    );
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(`${ORIGIN}/?view=shipments`);
  });
}

test('empty selection with print permission alone explains how to get a print link', async ({
  page,
}) => {
  await mount(page, 'bulk', '   ', ['shipment:print_handover']);
  await expect(page.getByRole('heading', { name: 'Chưa chọn vận đơn' })).toBeVisible();
  await expect(page.getByText(/gửi liên kết in nhãn/)).toBeVisible();
  await expect(page.getByRole('link')).toHaveCount(0);
  expect(await printCount(page)).toBe(0);
});

test('AC-LBL-02-07: an invalid selection sends nothing', async ({ page }) => {
  const bodies = await servePrint(page, () => printed([]));
  await mount(page, 'bulk', `${A},not-an-id`);
  await expect(page.getByTestId('label-bulk-invalid')).toBeVisible();
  await expect(page.getByTestId('label-print')).toHaveCount(0);
  expect(bodies).toEqual([]);
});

for (const [name, answer, testId, text] of [
  [
    'a cancelled shipment names its position',
    refusal(409, 'LABEL_NOT_AVAILABLE', 'shipment_ids[1].status', 'CANCELLED'),
    'label-print-no_label',
    `Vận đơn thứ 2 (${B}): Vận đơn đã huỷ`,
  ],
  [
    'an unknown no-label reason is the generic text',
    refusal(409, 'LABEL_NOT_AVAILABLE', 'shipment_ids[0].status', 'VOIDED'),
    'label-print-no_label',
    'hiện không có nhãn để in',
  ],
  [
    'a missing shipment names its position',
    refusal(404, 'RESOURCE_NOT_FOUND', 'shipment_ids[0]', 'NOT_FOUND'),
    'label-print-not_found',
    `Vận đơn thứ 1 (${A}) không tồn tại`,
  ],
  [
    'another 409 shows its code',
    refusal(409, 'SHIPMENT_LOCKED'),
    'label-print-conflict',
    'mã SHIPMENT_LOCKED',
  ],
  [
    '403 is forbidden',
    refusal(403, 'FORBIDDEN'),
    'label-print-forbidden',
    'shipment:print_handover',
  ],
] as const) {
  test(`AC-LBL-02-08: ${name}; nothing is printed`, async ({ page }) => {
    problems.get(page)!.allowed.push(answer.status);
    await servePrint(page, () => answer);
    await mount(page, 'bulk', `${A},${B}`);
    await page.getByTestId('label-print').click();
    await expect(page.getByTestId(testId)).toContainText(text);
    await expect(page.getByText(SECRET)).toHaveCount(0);
    await expect(page.getByTestId('label-batch')).toHaveCount(0);
    expect(await printCount(page)).toBe(0);
  });
}

test('AC-LBL-02-08: print in progress offers a retry that records the print', async ({ page }) => {
  problems.get(page)!.allowed.push(409);
  const bodies = await servePrint(page, (n) =>
    n === 1 ? refusal(409, 'PRINT_IN_PROGRESS') : printed([item(A, 2), item(B, 1)])
  );
  await mount(page, 'bulk', `${A},${B}`);
  await page.getByTestId('label-print').click();
  await expect(page.getByTestId('label-print-in_progress')).toContainText('corr-PRINT_IN_PROGRESS');
  expect(await printCount(page)).toBe(0);
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('label-printed')).toHaveCount(2);
  expect([bodies.length, await printCount(page)]).toEqual([2, 1]);
});

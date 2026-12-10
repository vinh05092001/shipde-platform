import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';
import { ok as trackingFound, PATH as TRACKING_PATH, SHIPMENT } from './shipment-tracking-harness';

// FEAT-SHP-06 Slice B (AC-SHP-06-08): the real cancel page, AuthProvider and fetch decoding run in
// Chromium; page.route serves the record check and cancelShipment (no app server, no database).
const ORIGIN = 'http://cancel.test';
const PATH = `/api/v1/shipments/${SHIPMENT}/cancel`;
const SECRET = 'internal detail: relation shipment_cancel_requests on db-host-7';

const request = (extra: object = {}) => ({
  cancel_request_id: '00000000-0000-4000-8000-0000000000aa',
  shipment_id: SHIPMENT,
  status: 'MANUAL_REQUIRED',
  failure_code: 'CARRIER_UNSUPPORTED',
  reason_code: 'DUPLICATE',
  attempt: 1,
  shipment_status: 'PICKING',
  next_action: 'CANCEL_ON_CARRIER_PORTAL',
  created_at: '2026-12-04T01:00:00.000Z',
  updated_at: '2026-12-04T01:00:00.000Z',
  ...extra,
});
const ok = (data: object, correlation = 'corr-200') => ({
  status: 200,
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
      import { ShipmentCancelPage } from './src/features/shipment-cancel/ShipmentCancelPage';
      import { AuthProvider } from './src/context/AuthContext';
      window.mountCancel = () => createRoot(document.getElementById('root')).render(
        <AuthProvider><ShipmentCancelPage shipmentId="${SHIPMENT}" /></AuthProvider>);`,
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
  await page.route(`${ORIGIN}${TRACKING_PATH}`, (route) => route.fulfill(trackingFound()));
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Hủy vận đơn</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Vận hành' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'session-token');
  });
});

/** Routes cancelShipment, mounts the page and records each request's key and body. */
async function serve(page: Page, answer: (n: number) => object) {
  const sent: { key: string | undefined; body: unknown }[] = [];
  await page.route(`${ORIGIN}${PATH}`, async (route) => {
    const req = route.request();
    expect(req.method()).toBe('POST');
    expect(req.headers().authorization).toBe('Bearer session-token');
    sent.push({ key: req.headers()['idempotency-key'], body: req.postDataJSON() });
    await route.fulfill(answer(sent.length));
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountCancel: () => void }).mountCancel());
  return sent;
}

async function confirmReason(page: Page, label: string) {
  await page.getByLabel(label).check();
  await page.getByTestId('cancel-open').click();
  await expect(page.getByTestId('cancel-dialog-reason')).toHaveText(label);
  await page.getByRole('button', { name: 'Xác nhận hủy' }).dblclick();
}

test('the sheet names the reason; back sends nothing; confirm sends once and shows the manual action', async ({
  page,
}) => {
  const sent = await serve(page, () => ok(request()));
  await expect(page.getByTestId('cancel-open')).toBeDisabled();
  await page.getByLabel('Tạo trùng vận đơn').check();
  await page.getByTestId('cancel-open').click();
  await expect(page.getByTestId('cancel-dialog')).toBeVisible();
  const dialog = page.getByRole('dialog', { name: 'Xác nhận hủy vận đơn' });
  await expect(dialog.getByRole('button', { name: 'Xác nhận hủy' })).toHaveAttribute(
    'data-variant',
    'destructive-solid'
  );
  await expect(dialog.getByRole('button', { name: 'Quay lại' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('cancel-open')).toBeFocused();
  expect(sent).toHaveLength(0);
  await page.getByTestId('cancel-open').click();
  await page.getByRole('button', { name: 'Quay lại' }).click();
  await expect(page.getByTestId('cancel-dialog')).toHaveCount(0);
  expect(sent).toHaveLength(0);
  await confirmReason(page, 'Tạo trùng vận đơn');
  const outcome = page.getByTestId('cancel-outcome-manual_required');
  await expect(outcome).toContainText('Cần hủy thủ công trên cổng hãng');
  await expect(outcome).toContainText('corr-200');
  expect(sent).toHaveLength(1);
  expect(sent[0].body).toEqual({ confirm: true, reason_code: 'DUPLICATE' });
  expect(sent[0].key).toMatch(/^web-cancel-[0-9a-f]{32}$/);
  expect(await new AxeBuilder({ page }).analyze().then((r) => r.violations)).toEqual([]);
});

test('an unknown outcome is retried with the same key, never as a new cancel, until confirmed', async ({
  page,
}) => {
  const sent = await serve(page, (n) =>
    n === 1
      ? ok(
          request({ status: 'OUTCOME_UNKNOWN', failure_code: null, next_action: 'RETRY_SAME_KEY' })
        )
      : n === 2
        ? error(500, 'INTERNAL_ERROR')
        : ok(
            request({
              status: 'CANCELLED',
              failure_code: null,
              shipment_status: 'CANCELLED',
              next_action: 'NONE',
              attempt: 2,
            }),
            'corr-3'
          )
  );
  await confirmReason(page, 'Tạo trùng vận đơn');
  await expect(page.getByTestId('cancel-outcome-outcome_unknown')).toContainText(
    'Chưa rõ hãng đã hủy hay chưa'
  );
  await expect(page.getByLabel('Hết hàng')).toBeDisabled();
  await expect(page.getByTestId('cancel-open')).toHaveCount(0);
  await page.getByTestId('cancel-retry').click();
  await expect(page.getByTestId('cancel-unavailable')).toBeVisible();
  await expect(page.getByTestId('cancel-unavailable')).not.toContainText(SECRET);
  await page.reload();
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountCancel: () => void }).mountCancel());
  await expect(page.getByTestId('cancel-held')).toBeVisible();
  await page.getByTestId('cancel-retry').click();
  await expect(page.getByTestId('cancel-outcome-cancelled')).toContainText('Đã hủy vận đơn');
  await expect(page.getByTestId('cancel-retry')).toHaveCount(0);
  expect(new Set(sent.map((s) => s.key)).size).toBe(1);
  expect(sent).toHaveLength(3);
});

for (const [status, code, testId, text] of [
  [403, 'SCOPE_FORBIDDEN', 'cancel-forbidden', 'Bạn không có quyền hủy vận đơn này (403)'],
  [404, 'RESOURCE_NOT_FOUND', 'cancel-not-found', 'Không tìm thấy vận đơn'],
  [
    409,
    'SHIPMENT_NOT_CANCELLABLE',
    'cancel-shipment-not-cancellable',
    'Vận đơn không còn hủy được',
  ],
] as const) {
  test(`${status} ${code} has its own state and closes the action`, async ({ page }) => {
    await serve(page, () => error(status, code));
    await confirmReason(page, 'Khách hàng yêu cầu hủy');
    const state = page.getByTestId(testId);
    await expect(state).toContainText(text);
    await expect(state).toContainText(`corr-${status}`);
    await expect(state).not.toContainText(SECRET);
    await expect(page.getByTestId('cancel-open')).toHaveCount(0);
  });
}

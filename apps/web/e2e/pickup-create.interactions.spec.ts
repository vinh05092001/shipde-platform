import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page, type Route } from '@playwright/test';

// FEAT-PUP-01 Slice B2 (AC-PUP-01-09, AC-PUP-01-15): the real create page, AuthProvider and fetch
// decoding run in Chromium; only createPickupRequest answers are stubbed through page.route (no app
// server, no database).
const ORIGIN = 'http://pickups-new.test';
const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const R1 = '00000000-0000-4000-8000-0000000000a1';
const USER = '00000000-0000-4000-8000-0000000000f1';
const SECRET = 'internal detail: relation pickup_request_items on db-host-7';

const recorded = (extra: object = {}) => ({
  id: R1,
  status: 'REQUESTED',
  carrier_account_id: '00000000-0000-4000-8000-0000000000c1',
  carrier_code: 'GHN',
  warehouse_id: '00000000-0000-4000-8000-0000000000d1',
  pickup_date: '2026-12-05',
  shift: 'MORNING',
  window_start: '2026-12-05T01:00:00.000Z',
  window_end: '2026-12-05T05:00:00.000Z',
  shipment_ids: [S1, S2],
  created_by: USER,
  created_at: '2026-12-04T03:00:00.000Z',
  cancelled_at: null,
  cancelled_by: null,
  ...extra,
});
const json = (status: number, body: object, correlation = `corr-${status}`) => ({
  status,
  contentType: 'application/json',
  headers: { 'x-correlation-id': correlation },
  body: JSON.stringify(body),
});
const ok = (correlation = 'corr-201') =>
  json(201, { data: recorded(), meta: { correlation_id: correlation } }, correlation);
const error = (status: number, code: string, fields?: object[]) =>
  json(status, {
    error: { code, message: SECRET, retryable: false, ...(fields ? { fields } : {}) },
    meta: { correlation_id: `corr-${status}` },
  });

let script: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { PickupCreatePage } from './src/features/pickup-requests/PickupCreatePage';
      import { AuthProvider } from './src/context/AuthContext';
      let root = null;
      window.mountCreate = (rawIds) => {
        root?.unmount();
        root = createRoot(document.getElementById('root'));
        root.render(<AuthProvider><PickupCreatePage rawIds={rawIds} /></AuthProvider>);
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
});

const signIn = (page: Page) =>
  page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Thủ kho' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'session-token');
  });

test.beforeEach(async ({ page }) => {
  // Today in Vietnam (UTC+7) is 2026-12-04, 10:00 there.
  await page.clock.setFixedTime(new Date('2026-12-04T03:00:00.000Z'));
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Tạo yêu cầu lấy hàng</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
  await signIn(page);
});

interface Sent {
  body: unknown;
  key: string | undefined;
}

/** Routes createPickupRequest, mounts the page with `?ids=` and records every POST. */
async function serve(page: Page, reply: (n: number) => object) {
  const posts: Sent[] = [];
  await page.route(`${ORIGIN}/api/v1/pickup-requests`, async (route: Route) => {
    const req = route.request();
    expect(req.method()).toBe('POST');
    expect(req.headers().authorization).toBe('Bearer session-token');
    posts.push({ body: req.postDataJSON(), key: req.headers()['idempotency-key'] });
    await route.fulfill(reply(posts.length));
  });
  await page.addScriptTag({ content: script });
  await mount(page);
  return posts;
}
const mount = (page: Page) =>
  page.evaluate(
    (ids) => (window as unknown as { mountCreate: (r: string) => void }).mountCreate(ids),
    `${S1},${S2}`
  );

test('uses accessible date/shift labels and defaults to an open Vietnam shift', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-12-04T06:00:00Z'));
  await serve(page, () => ({ status: 500 }));
  const date = page.getByRole('combobox', { name: 'Ngày lấy hàng', exact: true });
  const shift = page.getByRole('combobox', { name: 'Ca lấy hàng', exact: true });
  await expect(date).toHaveValue('2026-12-04');
  await expect(shift).toHaveValue('AFTERNOON');
  await expect(shift.getByRole('option', { name: /Ca sáng/ })).toHaveCount(0);
  await date.selectOption('2026-12-05');
  await expect(shift).toHaveValue('MORNING');
});

async function fill(page: Page, shift = 'MORNING') {
  await expect(page.getByTestId('pickup-create-count')).toHaveText('2 vận đơn');
  await page.getByTestId('pickup-create-date').selectOption('2026-12-05');
  await page.getByTestId('pickup-create-shift').selectOption(shift);
}

test('AC-09: the keeper requests a pickup once and sees the window and status from the API', async ({
  page,
}) => {
  const posts = await serve(page, () => ok());
  await fill(page);
  const ids = page.getByTestId('pickup-create-ids');
  await expect(ids).toBeAttached();
  await expect(ids).toBeHidden();
  await page.getByText('Sửa danh sách vận đơn', { exact: true }).click();
  await expect(ids).toHaveValue(S1 + '\n' + S2);
  await page.getByText('Sửa danh sách vận đơn', { exact: true }).click();
  expect(await new AxeBuilder({ page }).analyze().then((r) => r.violations)).toEqual([]);
  await page.getByTestId('pickup-create-submit').dblclick();
  const card = page.getByTestId('pickup-created');
  await expect(card.getByTestId('pickup-created-status')).toHaveText('Đã yêu cầu');
  await expect(card).toContainText('GHN');
  await expect(card).toContainText('Ca sáng (08:00–12:00)');
  await expect(card.getByTestId('pickup-created-window')).toContainText(
    'Từ 08:00 05/12/2026 đến 12:00 05/12/2026'
  );
  await expect(card.getByTestId('pickup-created-window')).toContainText('2 kiện');
  await expect(card.getByRole('link', { name: 'Bàn giao' })).toHaveAttribute(
    'href',
    `/pickups/${R1}/handover`
  );
  expect(posts).toHaveLength(1);
  expect(posts[0].body).toEqual({
    shipment_ids: [S1, S2],
    pickup_date: '2026-12-05',
    shift: 'MORNING',
  });
  expect(posts[0].key).toMatch(/^web-pickup-[0-9a-f]{32}$/);
  expect(await page.evaluate(() => sessionStorage.getItem('shipde_pickup_create_key'))).toBeNull();
});

test('AC-15: a lost answer and the remount after a 401 resend the same key; a new shift takes a new one', async ({
  page,
}) => {
  const posts = await serve(page, (n) =>
    n === 1
      ? error(500, 'INTERNAL_ERROR')
      : n === 2
        ? error(401, 'SESSION_INVALID')
        : ok('corr-replay')
  );
  await fill(page);
  await page.getByTestId('pickup-create-submit').click();
  const lost = page.getByTestId('pickup-create-unavailable');
  await expect(lost).toContainText('Chưa nhận được kết quả');
  const reference = lost.getByText('corr-500', { exact: true });
  await expect(reference).toBeAttached();
  await expect(reference).toBeHidden();
  await lost.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(reference).toBeVisible();
  await expect(lost).not.toContainText(SECRET);
  await page.getByTestId('pickup-create-submit').click();
  const signedOut = page.getByTestId('pickup-signed-out');
  await expect(signedOut).toBeVisible();
  await expect(signedOut).not.toContainText('corr-401');
  await signIn(page);
  // The held morning shift has now ended; an exact replay must still use it.
  await page.clock.setFixedTime(new Date('2026-12-05T06:00:00Z'));
  await mount(page);
  await expect(page.getByTestId('pickup-create-held')).toBeVisible();
  await expect(page.getByTestId('pickup-create-shift')).toHaveValue('MORNING');
  await expect(page.getByTestId('pickup-create-date')).toHaveValue('2026-12-05');
  await page.getByTestId('pickup-create-submit').click();
  const replay = page.getByTestId('pickup-created');
  const replayReference = replay.getByText('corr-replay', { exact: true });
  await expect(replayReference).toBeAttached();
  await expect(replayReference).toBeHidden();
  await replay.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(replayReference).toBeVisible();
  expect(posts).toHaveLength(3);
  expect(posts[1]).toEqual(posts[0]);
  expect(posts[2]).toEqual(posts[0]);
});

test('AC-15: a changed shift after a lost answer takes a new key', async ({ page }) => {
  const posts = await serve(page, (n) => (n === 1 ? error(503, 'UNAVAILABLE') : ok()));
  await fill(page);
  await page.getByTestId('pickup-create-submit').click();
  await expect(page.getByTestId('pickup-create-unavailable')).toBeVisible();
  await page.getByTestId('pickup-create-shift').selectOption('AFTERNOON');
  await page.getByTestId('pickup-create-submit').click();
  await expect.poll(() => posts.length).toBe(2);
  expect(posts[1].key).not.toBe(posts[0].key);
  expect((posts[1].body as { shift: string }).shift).toBe('AFTERNOON');
});

test('AC-15: refused shipments are named with fixed reasons and no server text', async ({
  page,
}) => {
  await serve(page, () =>
    error(409, 'PICKUP_NOT_ALLOWED', [
      { field: 'shipment_ids[0]', code: 'ALREADY_REQUESTED', message: SECRET },
      { field: 'shipment_ids[1]', code: 'NOT_AWAITING_PICKUP', message: SECRET },
    ])
  );
  await fill(page);
  await page.getByTestId('pickup-create-submit').click();
  const state = page.getByTestId('pickup-create-not-allowed');
  await expect(state).toContainText('Vận đơn số 1: đã có yêu cầu lấy hàng đang mở.');
  await expect(state).toContainText('Vận đơn số 2: không còn chờ lấy hàng.');
  await expect(state).not.toContainText(S1);
  await expect(state).not.toContainText(S2);
  const reference = state.getByText('corr-409', { exact: true });
  await expect(reference).toBeAttached();
  await expect(reference).toBeHidden();
  await state.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(reference).toBeVisible();
  await expect(state).not.toContainText(SECRET);
  expect(await page.evaluate(() => sessionStorage.getItem('shipde_pickup_create_key'))).toBeNull();
});

test('AC-15: a mixed batch shows the fixed sentence for its code', async ({ page }) => {
  await serve(page, () =>
    error(400, 'VALIDATION_ERROR', [
      { field: 'shipment_ids', code: 'MIXED_CARRIER_ACCOUNT', message: SECRET },
    ])
  );
  await fill(page);
  await page.getByTestId('pickup-create-submit').click();
  const state = page.getByTestId('pickup-create-invalid');
  await expect(state).toContainText('Các vận đơn phải cùng một tài khoản hãng.');
  await expect(state).not.toContainText(SECRET);
});

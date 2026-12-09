import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { contractErrors } from './openapi-response';
import { draft, failure, type Stub } from './shipment-draft-fixtures';
import { ORDER, WAREHOUSES } from './source-order-fixtures';

// FEAT-SHP-01 Slice C (D14, AC-SHP-01-10): the real order detail (SourceOrderDetailLoader) with
// the real OrderDraftEntry (esbuild bundle), inside the shell's permission context. Every
// createShipmentDraft answer is checked against its OpenAPI response schema before it is served.
// A test fails on page errors, console errors, foreign requests and undeclared HTTP errors.
const ORIGIN = 'http://order-draft.test';
const DRAFT_ID = '7d0c1f8e-2a4b-4c6d-8e9f-0a1b2c3d4e5f';
const OTHER_DRAFT = '9a8b7c6d-1111-4222-8333-444455556666';
const GRANTED = ['order:view', 'shipment:create_update'];

type Reply = Stub | 'abort';
type Post = { key: string | null; auth: string | null; body: unknown };

let script = '';
const problems = new WeakMap<Page, { list: string[]; allowed: number[] }>();
const allow = (page: Page, ...codes: number[]) => problems.get(page)!.allowed.push(...codes);

test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { ShellPermissions } from './src/components/shell/AppShell';
        import { SourceOrderDetailLoader } from './src/features/orders/source-order';
        const root = createRoot(document.getElementById('root'));
        let n = 0;
        window.mountOrder = (id, grants) => root.render(
          <ShellPermissions.Provider value={grants}>
            <SourceOrderDetailLoader key={++n} orderId={id} />
          </ShellPermissions.Provider>);`,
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
  const state = { list: [] as string[], allowed: [] as number[] };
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
    if (!state.allowed.includes(0)) state.list.push(`failed: ${r.url()}`);
  });
  page.on('response', (r) => {
    if (r.status() >= 400 && !state.allowed.includes(r.status()))
      state.list.push(`HTTP ${r.status()}: ${r.url()}`);
  });
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<main id="root"></main>' })
  );
  await page.route(`${ORIGIN}/api/v1/orders/${ORDER.id}`, (route) =>
    route.fulfill({ json: { data: ORDER } })
  );
  await page.route(/\/api\/v1\/warehouses\/[^/?]+$/, (route) =>
    route.fulfill({ json: { data: WAREHOUSES[0] } })
  );
  await page.goto(`${ORIGIN}/orders/${ORDER.id}`);
  await page.evaluate(() => localStorage.setItem('shipde_token', 'tok-1'));
  await page.addScriptTag({ content: script });
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)?.list ?? []).toEqual([]);
});

async function open(page: Page, grants: string[] | null) {
  await page.evaluate(
    ([id, g]) =>
      (window as unknown as { mountOrder: (i: string, g: unknown) => void }).mountOrder(id, g),
    [ORDER.id, grants] as const
  );
  await expect(page.getByTestId('source-order-detail')).toContainText('DH-1001');
}

/** Answers POST createShipmentDraft in turn ('abort' drops one) after the contract check. */
async function stubCreate(page: Page, ...replies: Reply[]) {
  const posts: Post[] = [];
  await page.route(`${ORIGIN}/api/v1/shipment-drafts`, async (route) => {
    const request = route.request();
    expect(request.method()).toBe('POST');
    posts.push({
      key: request.headers()['idempotency-key'] ?? null,
      auth: request.headers().authorization ?? null,
      body: request.postDataJSON(),
    });
    const reply = replies[Math.min(posts.length - 1, replies.length - 1)];
    if (reply === 'abort') return route.abort();
    expect(contractErrors('createShipmentDraft', reply.status, reply.json)).toEqual([]);
    return route.fulfill(reply);
  });
  return posts;
}

const created = (): Stub => {
  const ok = draft(1, { source_order_id: ORDER.id });
  return { ...ok, status: 201 };
};

test('AC-SHP-01-10: "Tạo vận đơn" on the order creates its draft once and opens it', async ({
  page,
}) => {
  await open(page, GRANTED);
  const posts = await stubCreate(page, created());
  const entry = page.getByTestId('order-draft-entry');
  await expect(entry.getByRole('heading', { name: 'Vận đơn' })).toBeVisible();
  const button = entry.getByRole('button', { name: 'Tạo vận đơn' });
  await button.dblclick();
  await expect(page).toHaveURL(`${ORIGIN}/shipment-drafts/${DRAFT_ID}`);
  expect(posts).toHaveLength(1);
  expect(posts[0].body).toEqual({ source_order_id: ORDER.id });
  expect(posts[0].auth).toBe('Bearer tok-1');
  expect(posts[0].key).toMatch(/^shp01-[0-9a-f]{32}$/);
});

test('an order that already has an open draft opens that draft', async ({ page }) => {
  allow(page, 409);
  await open(page, GRANTED);
  await stubCreate(
    page,
    failure(409, 'SHIPMENT_DRAFT_EXISTS', {
      next_action: 'OPEN_EXISTING_DRAFT',
      draft_id: OTHER_DRAFT,
    })
  );
  await page.getByRole('button', { name: 'Tạo vận đơn' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/shipment-drafts/${OTHER_DRAFT}`);
});

test('an unknown outcome is retried with the same key and never shows server text', async ({
  page,
}) => {
  allow(page, 0, 503);
  await open(page, GRANTED);
  const posts = await stubCreate(page, 'abort', failure(503, 'SERVICE_UNAVAILABLE'), created());
  const entry = page.getByTestId('order-draft-entry');
  await entry.getByRole('button', { name: 'Tạo vận đơn' }).click();
  await expect(entry.getByRole('alert')).toContainText('Chưa rõ yêu cầu đã được ghi nhận');
  await entry.getByRole('button', { name: 'Thử lại' }).click();
  await expect(entry.getByRole('alert')).toContainText('Mã tra cứu: corr-503');
  await expect(entry).not.toContainText('backend diagnostic secret');
  await entry.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/shipment-drafts/${DRAFT_ID}`);
  expect(posts).toHaveLength(3);
  expect(new Set(posts.map((p) => p.key)).size).toBe(1);
});

test('a refusal is settled: missing order data, scope and permission are named', async ({
  page,
}) => {
  allow(page, 400, 403);
  await open(page, GRANTED);
  await stubCreate(
    page,
    failure(400, 'VALIDATION_ERROR', {
      fields: [
        { field: 'weight_gram', code: 'INVALID', message: 'x' },
        { field: 'fee_payer', code: 'REQUIRED', message: 'x' },
      ],
    })
  );
  const entry = page.getByTestId('order-draft-entry');
  await entry.getByRole('button', { name: 'Tạo vận đơn' }).click();
  await expect(entry.getByRole('alert')).toContainText('thiếu hoặc sai khối lượng, bên trả phí');
  await expect(entry.getByRole('button', { name: 'Tạo vận đơn' })).toBeDisabled();

  await page.unroute(`${ORIGIN}/api/v1/shipment-drafts`);
  await open(page, [...GRANTED]);
  await stubCreate(page, failure(403, 'SCOPE_FORBIDDEN'));
  await page.getByRole('button', { name: 'Tạo vận đơn' }).click();
  await expect(page.getByTestId('order-draft-entry').getByRole('alert')).toContainText(
    'không có quyền tạo vận đơn'
  );
});

test('a role without shipment:create_update sees no shipment action', async ({ page }) => {
  await open(page, ['order:view']);
  await expect(page.getByTestId('order-draft-entry')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Tạo vận đơn' })).toHaveCount(0);
});

import { build } from 'esbuild';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';
import type { AddressNormalizeResult, SourceOrder } from '@shipde/contracts';

// FEAT-SRC-01 Slice B harness. The real form and detail components run in Chromium against stubbed
// API transport, so every click goes through React, fetch and the error decoding the app ships.
export const ORIGIN = 'http://orders.test';
export const WAREHOUSES = [
  {
    id: '0b6f1c1e-0000-4000-8000-000000000001',
    code: 'WH-HCM',
    name: 'Kho Quận 7',
    is_default: true,
  },
  {
    id: '0b6f1c1e-0000-4000-8000-000000000002',
    code: 'WH-HN',
    name: 'Kho Cầu Giấy',
    is_default: false,
  },
];
export const ORDER: SourceOrder = {
  id: '5d1c0a2e-0000-4000-8000-0000000000aa',
  source_system: 'MANUAL',
  version: 1,
  shipping_status: null,
  shipping_status_at: null,
  source_order_code: 'DH-1001',
  warehouse_id: WAREHOUSES[0].id,
  branch_id: null,
  recipient: { name: 'Nguyễn Thị Hồng Nhung', phone: '0901234567' },
  address: {
    canonical: null,
    line1: ' 12 Nguyễn Huệ ',
    province: 'TP. Hồ Chí Minh',
    district: 'Quận 1',
    ward: 'Bến Nghé',
  },
  items: [
    { line_no: 1, name: 'Áo thun', sku: 'AT-01', quantity: 2 },
    { line_no: 2, name: 'Quần jean', sku: null, quantity: 1 },
  ],
  parcels: [
    {
      sequence_no: 1,
      weight_gram: 800,
      length_cm: 30,
      width_cm: 20,
      height_cm: 10,
      declared_value_vnd: 450000,
    },
  ],
  expected_cod_vnd: 450000,
  fee_payer: 'RECIPIENT',
  note: 'Gọi trước khi giao',
  created_by: null,
  created_at: '2026-12-02T08:00:00.000Z',
  pii_masked: false,
};
export const MASKED: SourceOrder = {
  ...ORDER,
  recipient: { ...ORDER.recipient, phone: '090****567' },
  address: { ...ORDER.address, line1: '***' },
  pii_masked: true,
};

export function ambiguousAddress(reference_version: string): AddressNormalizeResult {
  const province = { code: '79', name: 'Thành phố Hồ Chí Minh' };
  return {
    status: 'AMBIGUOUS',
    requires_confirmation: true,
    unmatched_level: null,
    reference_version,
    candidates: [
      { province, district: null, ward: { code: '26734', name: 'Phường Bến Nghé' } },
      { province, district: null, ward: { code: '26735', name: 'Xã Bến Nghé' } },
    ],
  };
}

let script: string;
const problems = new WeakMap<Page, { list: string[]; allowed: number[] }>();
/** Declares the HTTP error statuses a test expects; 0 declares an aborted (failed) request. */
export const allowHttp = (page: Page, ...statuses: number[]) =>
  problems.get(page)!.allowed.push(...statuses);

/** Registers the bundle, the runtime guard and the default warehouse stub for the calling spec. */
export function registerOrderHarness() {
  test.beforeAll(async () => {
    const bundle = await build({
      stdin: {
        contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { NewSourceOrder, SourceOrderDetailLoader } from './src/features/orders/source-order';
        const root = createRoot(document.getElementById('root'));
        let n = 0;
        window.mountOrders = (id) => root.render(id
          ? <SourceOrderDetailLoader key={++n} orderId={id} />
          : <NewSourceOrder key={++n} />);`,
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

  // Runtime guard, as in the carrier catalog suite: page errors, console errors, foreign requests,
  // failed requests and undeclared HTTP errors fail the test.
  test.beforeEach(async ({ page }) => {
    const state = { list: [] as string[], allowed: [] as number[] };
    problems.set(page, state);
    page.on('pageerror', (error) => state.list.push(`pageerror: ${error.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
        state.list.push(m.text());
    });
    page.on('request', (r) => {
      if (new URL(r.url()).origin !== ORIGIN) state.list.push(`unexpected request: ${r.url()}`);
    });
    page.on('requestfailed', (r) => {
      if (!state.allowed.includes(0)) state.list.push(`request failed: ${r.url()}`);
    });
    page.on('response', (r) => {
      if (r.status() >= 400 && !state.allowed.includes(r.status()))
        state.list.push(`HTTP ${r.status()}: ${r.url()}`);
    });
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    );
    await page.route('**/api/v1/warehouses**', (route) =>
      route.fulfill({ json: { success: true, data: WAREHOUSES } })
    );
    await page.route(/\/api\/v1\/warehouses\/[^/?]+$/, (route) =>
      route.fulfill({ json: { success: true, data: WAREHOUSES[0] } })
    );
    await page.route('**/api/v1/me/preferences', (route) =>
      route.fulfill({ json: { data: { default_warehouse_id: null } } })
    );
    await page.route('**/api/v1/shops/profile', (route) =>
      route.fulfill({ json: { success: true, data: {} } })
    );
    await page.goto(`${ORIGIN}/orders/new`);
    await page.addScriptTag({ content: script });
  });

  test.afterEach(async ({ page }) => {
    expect(problems.get(page)?.list ?? []).toEqual([]);
  });
}

export const mount = (page: Page, id?: string) =>
  page.evaluate(
    (orderId) => (window as unknown as { mountOrders: (id?: string) => void }).mountOrders(orderId),
    id
  );

type Post = { key: string | null; body: Record<string, unknown> };
type Reply = Parameters<Route['fulfill']>[0] | 'abort';
/** Answers POST /orders with the given responses in turn ('abort' drops one) and records each. */
export async function stubCreate(page: Page, ...replies: Reply[]) {
  const posts: Post[] = [];
  await page.route('**/api/v1/orders', (route) => {
    const request = route.request();
    posts.push({ key: request.headers()['idempotency-key'] ?? null, body: request.postDataJSON() });
    const reply = replies[Math.min(posts.length - 1, replies.length - 1)];
    return reply === 'abort' ? route.abort() : route.fulfill(reply);
  });
  return posts;
}

export async function fillOrder(page: Page) {
  const form = page.getByRole('form', { name: 'Tạo đơn nguồn thủ công' });
  await form.getByLabel('Mã đơn nguồn').fill('DH-1001');
  await form.getByLabel('Kho gửi').selectOption(WAREHOUSES[0].id);
  await form.getByLabel('Tên người nhận').fill(ORDER.recipient.name);
  await form.getByLabel('Số điện thoại').fill('0901 234 567');
  await form.getByLabel('Số nhà, đường').fill(' 12 Nguyễn Huệ ');
  await form.getByLabel('Phường/xã').fill('Bến Nghé');
  await form.getByLabel('Quận/huyện').fill('Quận 1');
  await form.getByLabel('Tỉnh/thành phố').fill('TP. Hồ Chí Minh');
  await form.getByLabel('Tên hàng 1').fill('Áo thun');
  await form.getByLabel('SKU').first().fill('AT-01');
  await form.getByLabel('Số lượng').first().fill('2');
  await form.getByRole('button', { name: 'Thêm dòng hàng' }).click();
  await form.getByLabel('Tên hàng 2').fill('Quần jean');
  await form.getByLabel('Khối lượng (gram)').fill('800');
  await form.getByLabel('Khai giá (VND)').fill('450.000');
  await form.getByLabel('Dài (cm)').fill('30');
  await form.getByLabel('Rộng (cm)').fill('20');
  await form.getByLabel('Cao (cm)').fill('10');
  await form.getByLabel('COD (VND)').fill('450000');
  await form.getByLabel('Bên trả phí').selectOption('RECIPIENT');
  await form.getByLabel('Ghi chú').fill('Gọi trước khi giao');
  await form.getByRole('checkbox', { name: /hàng cấm/ }).check();
  return form;
}

export const created = {
  status: 201,
  json: { data: ORDER, meta: { correlation_id: 'create-ok' } },
};

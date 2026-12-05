import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, type Route, test } from '@playwright/test';

// FEAT-AUD-07 Slice B (AC-AUD-07-04/05): the real findings screen, AuthProvider and decoding run in
// Chromium; only listShipmentFindings answers are stubbed through page.route (no server, no DB).
const ORIGIN = 'http://findings.test';
const SHIPMENT = '00000000-0000-4000-8000-000000000001';
const PATH = `/api/v1/shipments/${SHIPMENT}/findings`;
const SECRET = 'internal detail: relation discrepancies on db-host-7';

const finding = (n: number, extra: object = {}, evidence: object = {}) => ({
  finding_id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  rule: { code: 'D1_WEIGHT', title: 'Chênh lệch khối lượng', description: 'Khối lượng khác.' },
  status: 'OPEN',
  amount_vnd: 12000,
  created_at: '2026-12-03T01:00:00Z',
  resolved_at: null,
  evidence: {
    metric: 'WEIGHT_G',
    expected: 1000,
    observed: 1500,
    observed_source: 'STATEMENT_ROW',
    statement_row: {
      statement_id: '00000000-0000-4000-8000-0000000000aa',
      line_number: 7,
      fee_type: '<b>FREIGHT</b>',
    },
    ...evidence,
  },
  ...extra,
});
const findings = (extra: object = {}) => ({
  shipment_id: SHIPMENT,
  tracking_code: 'GHNLM8X2K9',
  order_code: 'ORD-1',
  carrier_code: 'GHN',
  finding_count: 1,
  findings_truncated: false,
  findings: [finding(1)],
  ...extra,
});
const ok = (data: object = findings(), correlation = 'corr-200') => ({
  status: 200,
  headers: { 'Cache-Control': 'private, no-store', 'x-correlation-id': correlation },
  json: { data, meta: { correlation_id: correlation } },
});
const failure = (status: number) => ({
  status,
  headers: { 'x-correlation-id': `corr-${status}` },
  contentType: 'application/json',
  body: `{"error":{"code":"X","message":"${SECRET}"`,
});

let script: string;
const problems = new WeakMap<Page, { list: string[]; allowed: number[] }>();

test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { ShipmentFindingsScreen } from './src/features/audit-findings/ShipmentFindingsScreen';
      import { AuthProvider } from './src/context/AuthContext';
      window.mountFindings = () => createRoot(document.getElementById('root')).render(
        <AuthProvider><ShipmentFindingsScreen shipmentId="${SHIPMENT}" /></AuthProvider>);`,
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
  page.on('response', (r) => {
    if (r.status() >= 400 && !state.allowed.includes(r.status()))
      state.list.push(`HTTP ${r.status()}: ${r.url()}`);
  });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Phát hiện đối soát</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Kế toán' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'session-token');
  });
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)!.list).toEqual([]);
});

async function serve(page: Page, answer: (n: number, route: Route) => unknown) {
  const seen = { count: 0 };
  await page.route(`${ORIGIN}${PATH}`, async (route) => {
    seen.count += 1;
    expect(route.request().headers().authorization).toBe('Bearer session-token');
    const reply = await answer(seen.count, route);
    if (reply) await route.fulfill(reply as Parameters<Route['fulfill']>[0]).catch(() => {});
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountFindings: () => void }).mountFindings());
  return seen;
}

test('lists every finding with rule, figures and source; refresh keeps the list', async ({
  page,
}) => {
  let release: () => void = () => {};
  const held = new Promise<void>((done) => (release = done));
  const duplicate = finding(
    2,
    {
      rule: { code: 'D4_DUPLICATE', title: 'Trừ phí trùng', description: 'Tính phí nhiều lần.' },
      amount_vnd: -30000,
      status: 'DISPUTED',
    },
    {
      metric: 'FEE_VND',
      expected: null,
      observed: 30000,
      observed_source: 'SHIPMENT',
      statement_row: null,
    }
  );
  const seen = await serve(page, async (n) => {
    if (n === 2) await held;
    return n === 1
      ? ok(findings({ finding_count: 2, findings: [finding(1), duplicate] }))
      : ok(findings({ finding_count: 0, findings: [] }), 'corr-2');
  });
  const cards = page.getByTestId('finding');
  await expect(cards).toHaveCount(2);
  await expect(page.getByTestId('findings-code')).toHaveText('GHNLM8X2K9');
  await expect(cards.nth(0)).toContainText('Chênh lệch khối lượng');
  await expect(cards.nth(0).getByTestId('finding-expected')).toHaveText('1.000 g');
  await expect(cards.nth(0).getByTestId('finding-observed')).toHaveText('1.500 g');
  await expect(cards.nth(0).getByTestId('finding-source')).toHaveText(
    'Dòng 7 trên đối soát của hãng'
  );
  await expect(cards.nth(0).getByTestId('finding-row')).toContainText('<b>FREIGHT</b>');
  await expect(cards.nth(0).getByTestId('finding-amount')).toHaveText('+12.000 ₫');
  await expect(cards.nth(1).getByTestId('finding-status')).toHaveText('Đang khiếu nại');
  await expect(cards.nth(1).getByTestId('finding-expected')).toHaveText('—');
  await expect(cards.nth(1).getByTestId('finding-source')).toHaveText('Số liệu lưu trên vận đơn');
  await expect(page.getByText('corr-200')).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  const refresh = page.getByTestId('findings-refresh');
  await refresh.click();
  await expect(refresh).toBeDisabled();
  await expect(cards).toHaveCount(2);
  expect(seen.count).toBe(2);
  release();
  await expect(page.getByTestId('findings-empty')).toBeVisible();
});

test('a truncated list says how many exist', async ({ page }) => {
  const many = Array.from({ length: 200 }, (_, i) => finding(i));
  await serve(page, () =>
    ok(findings({ finding_count: 250, findings_truncated: true, findings: many }))
  );
  await expect(page.getByTestId('findings-truncated')).toContainText(
    '200 phát hiện cũ nhất trên tổng 250'
  );
});

for (const [status, state] of [
  [403, 'findings-forbidden'],
  [404, 'findings-not_found'],
  [503, 'findings-unavailable'],
] as const) {
  test(`${status} shows ${state} with the lookup code and no server text`, async ({ page }) => {
    problems.get(page)!.allowed.push(status);
    await serve(page, () => failure(status));
    await expect(page.getByTestId(state)).toBeVisible();
    await expect(page.getByText(`corr-${status}`)).toBeVisible();
    await expect(page.getByText(SECRET)).toHaveCount(0);
  });
}

test('an off-contract answer is unavailable; retry re-reads', async ({ page }) => {
  const seen = await serve(page, (n) =>
    n === 1 ? ok(findings({ shipment_id: '00000000-0000-4000-8000-000000000009' })) : ok()
  );
  await expect(page.getByTestId('findings-unavailable')).toBeVisible();
  await expect(page.getByTestId('finding')).toHaveCount(0);
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('finding')).toHaveCount(1);
  expect(seen.count).toBe(2);
});

test('a 401 signs out and shows the sign-in state with its lookup code', async ({ page }) => {
  problems.get(page)!.allowed.push(401);
  await serve(page, () => failure(401));
  await expect(page.getByTestId('findings-session')).toBeVisible();
  await expect(page.getByText('corr-401')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

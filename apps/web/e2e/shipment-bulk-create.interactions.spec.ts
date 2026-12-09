import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { sessionKey } from '../src/features/shipment-drafts/frozen-store';
import { contractErrors } from './openapi-response';
import { ROWS, SHIPMENT_A, SHIPMENT_C, job, resolved } from './shipment-bulk-create-fixtures';
import { ACCOUNT, accounts, isAccountOptions } from './shipment-create-fixtures';
import { ORIGIN, type Stub } from './shipment-draft-fixtures';

// FEAT-SHP-03 Slice B (AC-SHP-03-06): the real BulkCreatePanel against stubbed account and job
// answers, each checked against its OpenAPI response schema before it is served. The screen sends
// one key with the selected rows, resends only that key and those rows, and lists every row with
// its outcome and next action.
type Queued = Stub | 'timeout';
let script = '';
let starts: Queued[] = [];
let reads: Stub[] = [];
const sent = new WeakMap<Page, { key: string; body: unknown }[]>();
const problems = new WeakMap<Page, string[]>();
const SELECTION = `shipde.bulk-create.v1:${sessionKey('tok-1')}:selection`;

test.beforeAll(async () => {
  const { build } = createRequire(resolve('package.json'))('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { ShellPermissions } from './src/components/shell/AppShell';
        import { BulkCreatePanel } from './src/features/shipment-bulk-create/BulkCreatePanel';
        const expired = () => sessionStorage.setItem('expired', '1');
        const grants = ['shipment:create_update'];
        if (new URLSearchParams(location.search).has('print')) grants.push('shipment:print_handover');
        createRoot(document.getElementById('root')).render(
          <ShellPermissions.Provider value={grants}>
            <BulkCreatePanel token="tok-1" onExpired={expired} />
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
  const seen: string[] = [];
  problems.set(page, seen);
  sent.set(page, []);
  page.on('pageerror', (e) => seen.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
      seen.push(`console: ${m.text()}`);
  });
  const serve = (route: Parameters<Parameters<Page['route']>[1]>[0], op: string, stub: Stub) => {
    expect(contractErrors(op, stub.status, stub.json), op).toEqual([]);
    return route.fulfill(stub);
  };
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<main id="root"></main>' })
  );
  await page.route(
    (url) => url.origin === ORIGIN && isAccountOptions(url),
    (route) => route.fulfill(accounts())
  );
  await page.route(`${ORIGIN}/api/v1/shipment-drafts/bulk-create-jobs**`, (route) => {
    const request = route.request();
    if (request.method() === 'GET')
      return serve(route, 'getShipmentBulkCreateJob', reads.shift() ?? job(0, 'RUNNING'));
    const key = request.headers()['idempotency-key'];
    sent.get(page)?.push({ key, body: request.postDataJSON() });
    const next = starts.shift();
    if (!next || next === 'timeout') return route.abort('timedout');
    return serve(route, 'startShipmentBulkCreateJob', next);
  });
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)).toEqual([]);
});

async function open(page: Page, queues: { start?: Queued[]; read?: Stub[]; canPrint?: boolean }) {
  starts = queues.start ?? [];
  reads = queues.read ?? [];
  await page.goto(`${ORIGIN}/${queues.canPrint ? '?print' : ''}`);
  const selection = ROWS.map(({ draft_id, version }) => ({ draft_id, version }));
  await page.evaluate(
    ([k, v]) => sessionStorage.setItem(k, v),
    [SELECTION, JSON.stringify(selection)]
  );
  await page.addScriptTag({ content: script });
}

test('the selected drafts go out as one job, every row is listed, and only that batch is resent', async ({
  page,
}) => {
  await open(page, {
    start: [job(0, 'RUNNING', 202), resolved()].map((s) => ({ ...s, status: 202 })),
    read: [job(2, 'RUNNING'), job(3, 'COMPLETED')],
  });
  await expect(page.getByTestId('bulk-selection').locator('li')).toHaveCount(3);
  await page.getByLabel('Tài khoản hãng vận chuyển cho cả lô').selectOption(ACCOUNT);
  await page.getByTestId('bulk-send').click();
  const rows = page.getByTestId('bulk-row');
  await expect(rows).toHaveCount(3);
  await expect(page.getByTestId('bulk-progress')).toContainText('3/3');
  await expect(rows.nth(0)).toContainText('GHN123ABC');
  await expect(rows.nth(1)).toContainText('phiên bản 4');
  await expect(rows.nth(2)).toHaveAttribute('data-outcome', 'NOT_CONFIRMED');
  await expect(page.getByTestId('bulk-finish')).toHaveCount(0);
  await page.getByTestId('bulk-resend').click();
  await expect(page.getByTestId('bulk-finish')).toBeVisible();
  await expect(rows.nth(2)).toHaveAttribute('data-outcome', 'COMMAND');
  const calls = sent.get(page) ?? [];
  expect(calls).toHaveLength(2);
  expect(calls[0]).toEqual({ key: calls[0]?.key, body: { rows: ROWS } });
  expect(calls[1]).toEqual(calls[0]);
  expect(calls[0]?.key).toMatch(/^shp03b-[0-9a-f]{32}$/);
});

test('a lost start survives a reload and is only ever resent with the same key and rows', async ({
  page,
}) => {
  await open(page, { start: ['timeout', { ...job(3, 'COMPLETED'), status: 202 }] });
  await page.getByLabel('Tài khoản hãng vận chuyển cho cả lô').selectOption(ACCOUNT);
  await page.getByTestId('bulk-send').click();
  await expect(page.getByTestId('bulk-error')).toContainText('Chưa rõ');
  await expect(page.getByTestId('bulk-row')).toHaveCount(3);
  await page.reload();
  await page.addScriptTag({ content: script });
  // The reopened tab offers only the resend of the frozen batch; nothing leaves on its own.
  await expect(page.getByTestId('bulk-resend')).toBeVisible();
  await expect(page.getByTestId('bulk-send')).toHaveCount(0);
  expect(sent.get(page)).toHaveLength(1);
  await page.getByTestId('bulk-resend').click();
  await expect(page.getByTestId('bulk-progress')).toContainText('3/3');
  const calls = sent.get(page) ?? [];
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(calls[0]);
});

test('selected confirmed shipments open the label screen in row order without printing', async ({
  page,
}) => {
  const printRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/api/v1/shipments/labels/print')) printRequests.push(request.url());
  });
  await open(page, { start: [{ ...resolved(), status: 202 }], canPrint: true });
  await page.getByLabel('Tài khoản hãng vận chuyển cho cả lô').selectOption(ACCOUNT);
  await page.getByTestId('bulk-send').click();

  const rows = page.getByTestId('bulk-row');
  const first = rows.nth(0).getByRole('checkbox', { name: 'Chọn để in nhãn' });
  const third = rows.nth(2).getByRole('checkbox', { name: 'Chọn để in nhãn' });
  const labels = page.getByRole('link', { name: 'Mở trang in 2 nhãn' });
  await expect(first).toBeVisible();
  await expect(rows.nth(1).getByRole('checkbox')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Mở trang in/ })).toHaveCount(0);
  await third.check();
  await first.check();
  await expect(labels).toHaveAttribute('href', `/shipments/labels?ids=${SHIPMENT_A},${SHIPMENT_C}`);
  await first.uncheck();
  await expect(page.getByRole('link', { name: 'Mở trang in 1 nhãn' })).toHaveAttribute(
    'href',
    `/shipments/labels?ids=${SHIPMENT_C}`
  );
  await first.check();
  await labels.click();
  await expect(page).toHaveURL(`${ORIGIN}/shipments/labels?ids=${SHIPMENT_A},${SHIPMENT_C}`);
  expect(printRequests).toEqual([]);
});

test('operators without print permission see completed rows without label controls', async ({
  page,
}) => {
  await open(page, { start: [{ ...resolved(), status: 202 }] });
  await page.getByLabel('Tài khoản hãng vận chuyển cho cả lô').selectOption(ACCOUNT);
  await page.getByTestId('bulk-send').click();

  await expect(page.getByTestId('bulk-finish')).toBeVisible();
  await expect(page.getByTestId('bulk-progress')).toContainText('2 đã tạo');
  await expect(page.getByTestId('bulk-rows').getByRole('checkbox')).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Mở trang in/ })).toHaveCount(0);
});

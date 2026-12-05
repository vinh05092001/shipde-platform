import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page, type Route } from '@playwright/test';

// FEAT-CAS-04 Slice B: the real case screen with its "Kỳ đối soát" section, AuthProvider and
// fetch decoding run in Chromium; only HTTP answers are stubbed through page.route.
const ORIGIN = 'http://finding-case-periods.test';
const FINDING = '11111111-1111-4111-8111-111111111111';
const CASE_ID = '22222222-2222-4222-8222-222222222222';
const ACTOR = '33333333-3333-4333-8333-333333333333';
const CASE_URL = `${ORIGIN}/api/v1/findings/${FINDING}/case`;
const SECRET = 'internal detail: relation finding_case_periods on db-host-7';

const theCase = {
  json: {
    data: {
      id: CASE_ID,
      finding_id: FINDING,
      status: 'CLOSED_UNRECOVERED',
      suspected_vnd: 1250000,
      verified_vnd: null,
      accepted_vnd: null,
      received_vnd: null,
      opened_by: ACTOR,
      opened_at: '2026-10-04T03:15:00.000Z',
      finding: {
        type: 'D1_WEIGHT',
        status: 'OPEN',
        tracking_code: 'GHN123456',
        shipment_id: '44444444-4444-4444-8444-444444444444',
      },
    },
    meta: { correlation_id: 'corr-case' },
  },
};
const periods = (carried: string[], status = 200, correlation = `corr-${status}`) => ({
  status,
  json: {
    data: {
      case_id: CASE_ID,
      finding_id: FINDING,
      origin_period: '2026-10',
      periods: carried.map((period) => ({
        period,
        carried_by: ACTOR,
        carried_at: '2026-12-04T03:15:00.000Z',
      })),
    },
    meta: { correlation_id: correlation },
  },
});
const failure = (status: number, code: string, field?: string) => ({
  status,
  json: {
    error: {
      code,
      message: SECRET,
      retryable: false,
      ...(field && { fields: [{ field: 'period', code: field, message: SECRET }] }),
    },
    meta: { correlation_id: `corr-${field ?? code}` },
  },
});

let script: string;
/** Page errors and requests to any other origin, per test; each test must end with none. */
const problems = new WeakMap<Page, string[]>();

test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { FindingCaseScreen } from './src/features/finding-cases/FindingCaseScreen';
      import { AuthProvider } from './src/context/AuthContext';
      window.mountCase = () => createRoot(document.getElementById('root')).render(
        <AuthProvider><FindingCaseScreen findingId="${FINDING}" /></AuthProvider>);`,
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
  const list: string[] = [];
  problems.set(page, list);
  page.on('pageerror', (e) => list.push(`pageerror: ${e.message}`));
  page.on('request', (r) => {
    if (new URL(r.url()).origin !== ORIGIN) list.push(`foreign: ${r.url()}`);
  });
  await page.clock.setFixedTime(new Date('2026-12-04T03:00:00Z'));
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Hồ sơ</title></head><body><div id="root"></div></body></html>',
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
  expect(problems.get(page)).toEqual([]);
});

type Answer = (route: Route) => unknown;
/** Answers the case read, then each periods GET and PUT in turn; records each periods request. */
async function mount(page: Page, reads: Answer[], carries: Answer[] = []) {
  const requests: { method: string; path: string; body: string | null }[] = [];
  await page.route(CASE_URL, (route) => route.fulfill(theCase));
  await page.route(`${CASE_URL}/periods**`, async (route) => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname;
    requests.push({ method, path, body: request.postData() });
    const reply = await (method === 'PUT' ? carries : reads).shift()?.(route);
    if (reply) await route.fulfill(reply as Parameters<Route['fulfill']>[0]).catch(() => {});
  });
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountCase: () => void }).mountCase());
  return requests;
}

const section = (page: Page) => page.getByRole('region', { name: 'Kỳ đối soát' });

test('AC-CAS-04-07/08: the periods, then one PUT carries a closed case; its state stays', async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const requests = await mount(
    page,
    [() => periods(['2026-11'])],
    [async () => (await held, periods(['2026-11', '2026-12'], 201))]
  );
  await expect(page.getByTestId('periods-origin')).toHaveText('2026-10');
  await expect(page.getByTestId('periods-list')).toContainText('2026-11');
  await expect(page.getByLabel('Chuyển sang kỳ')).toHaveValue('2026-12');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  const button = section(page).getByRole('button', { name: 'Chuyển sang kỳ này' });
  await button.click();
  const busy = section(page).getByRole('button', { name: 'Đang chuyển…' });
  await expect(busy).toHaveAttribute('aria-disabled', 'true');
  await busy.click({ force: true });
  release();
  await expect(page.getByTestId('periods-carried')).toContainText('Trạng thái hồ sơ không đổi');
  await expect(page.getByTestId('periods-list')).toContainText('2026-12');
  await expect(page.getByTestId('case-state')).toHaveText('Đóng, không thu hồi');
  await expect(page.getByLabel('Chuyển sang kỳ')).toHaveValue('2027-01');
  expect(requests.filter((r) => r.method === 'PUT')).toEqual([
    { method: 'PUT', path: `/api/v1/findings/${FINDING}/case/periods/2026-12`, body: null },
  ]);
});

test('AC-CAS-04-09/11: a refused month, then an unknown carry retried with the same PUT', async ({
  page,
}) => {
  const requests = await mount(
    page,
    [() => periods([])],
    [
      () => failure(400, 'VALIDATION_ERROR', 'TOO_FAR_AHEAD'),
      () => failure(409, 'CONFLICT'),
      () => periods(['2026-12'], 200, 'corr-again'),
    ]
  );
  await expect(page.getByTestId('periods-empty')).toBeVisible();
  const carry = section(page).getByRole('button', { name: 'Chuyển sang kỳ này' });
  await carry.click();
  await expect(page.getByTestId('periods-carry-rejected')).toContainText('tháng kế tiếp');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await carry.click();
  await expect(page.getByTestId('periods-carry-unknown')).toContainText('corr-CONFLICT');
  await section(page).getByRole('button', { name: 'Thử chuyển kỳ lại' }).click();
  await expect(page.getByTestId('periods-already')).toContainText('corr-again');
  const puts = requests.filter((r) => r.method === 'PUT').map((r) => r.path);
  expect(new Set(puts).size).toBe(1);
  expect(puts).toHaveLength(3);
});

test('AC-CAS-04-11: a failed list shows the error; retry reads again', async ({ page }) => {
  await mount(page, [() => failure(503, 'SERVICE_UNAVAILABLE'), () => periods([])]);
  await expect(page.getByTestId('periods-error')).toContainText('corr-SERVICE_UNAVAILABLE');
  await section(page).getByRole('button', { name: 'Tải lại danh sách kỳ' }).click();
  await expect(page.getByTestId('periods-empty')).toBeVisible();
});

test('AC-CAS-04-10: 403 locks the section; the case stays', async ({ page }) => {
  await mount(page, [() => failure(403, 'FORBIDDEN')]);
  await expect(page.getByTestId('periods-forbidden')).toContainText('corr-FORBIDDEN');
  await expect(page.getByTestId('case-state')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('AC-CAS-04-10: a 401 on the list signs out with its lookup code', async ({ page }) => {
  await mount(page, [() => failure(401, 'SESSION_INVALID')]);
  await expect(page.getByTestId('signed-out')).toContainText('corr-SESSION_INVALID');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

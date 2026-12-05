import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page, type Route } from '@playwright/test';

// FEAT-CAS-03 Slice B: the real case screen with its decision section, AuthProvider and fetch
// decoding run in Chromium; only HTTP answers are stubbed through page.route.
const ORIGIN = 'http://finding-case-decision.test';
const FINDING = '11111111-1111-4111-8111-111111111111';
const CASE_URL = `${ORIGIN}/api/v1/findings/${FINDING}/case`;
const SECRET = 'internal detail: relation finding_cases on db-host-7';

const theCase = (status: string, correlation = `corr-${status}`) => ({
  status: 200,
  json: {
    data: {
      id: '22222222-2222-4222-8222-222222222222',
      finding_id: FINDING,
      status,
      suspected_vnd: 1250000,
      verified_vnd: 1250000,
      accepted_vnd: null,
      received_vnd: null,
      opened_by: '33333333-3333-4333-8333-333333333333',
      opened_at: '2026-12-04T03:15:00.000Z',
      finding: {
        type: 'D1_WEIGHT',
        status: 'OPEN',
        tracking_code: 'GHN123456',
        shipment_id: '44444444-4444-4444-8444-444444444444',
      },
    },
    meta: { correlation_id: correlation },
  },
});
const failure = (status: number, code: string) => ({
  status,
  json: {
    error: { code, message: SECRET, retryable: status >= 500 },
    meta: { correlation_id: `corr-${code}` },
  },
});

let script: string;
const errors = new WeakMap<Page, string[]>();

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
  errors.set(page, list);
  page.on('pageerror', (e) => list.push(e.message));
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
  expect(errors.get(page)).toEqual([]);
});

type Answer = () => unknown;
/** Answers each case GET and each decision POST in turn; records every request in order. */
async function mount(page: Page, reads: Answer[], decisions: Answer[]) {
  const requests: string[] = [];
  const answer = (list: Answer[]) => async (route: Route) => {
    const request = route.request();
    requests.push(`${request.method()} ${request.postData() ?? ''}`.trim());
    const reply = await list.shift()?.();
    if (reply) await route.fulfill(reply as Parameters<Route['fulfill']>[0]).catch(() => {});
  };
  await page.route(CASE_URL, answer(reads));
  await page.route(`${CASE_URL}/transitions`, answer(decisions));
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountCase: () => void }).mountCase());
  return requests;
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const PARTIAL = JSON.stringify({ from: 'SUBMITTED', to: 'CARRIER_ACCEPTED_PARTIAL' });

test('AC-CAS-03-08/09: the decisions of the state; confirm, one POST, the panel moves on', async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const requests = await mount(
    page,
    [() => theCase('SUBMITTED')],
    [async () => (await held, theCase('CARRIER_ACCEPTED_PARTIAL', 'corr-decided'))]
  );
  const section = page.getByTestId('case-decisions');
  await expect(section.getByRole('button')).toHaveText([
    'Hãng chấp nhận toàn bộ',
    'Hãng chấp nhận một phần',
    'Hãng từ chối',
  ]);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await button(page, 'Hãng chấp nhận một phần').click();
  await expect(page.getByTestId('decision-confirm')).toContainText(
    'Đã gửi hãng → Hãng chấp nhận một phần'
  );
  expect(requests).toEqual(['GET']);
  await button(page, 'Xác nhận').click();
  await expect(section.getByRole('status')).toHaveText('Đang ghi quyết định…');
  // Pressed while pending (aria-disabled, so forced): nothing is chosen or sent.
  await button(page, 'Hãng từ chối').click({ force: true });
  await expect(page.getByTestId('decision-confirm')).toHaveCount(0);
  release();
  await expect(page.getByTestId('case-state')).toHaveText('Hãng chấp nhận một phần');
  await expect(page.getByTestId('decision-case')).toContainText('Đã ghi quyết định');
  await expect(page.getByTestId('decision-case')).toContainText('corr-decided');
  await expect(section.getByRole('button')).toHaveText([
    'Gửi bổ sung',
    'Ghi nhận chấp nhận, chờ hãng trả',
  ]);
  expect(requests).toEqual(['GET', `POST ${PARTIAL}`]);
});

test('AC-CAS-03-10: a stale view writes nothing and re-reads the case', async ({ page }) => {
  const requests = await mount(
    page,
    [() => theCase('SUBMITTED'), () => theCase('CARRIER_REJECTED')],
    [() => failure(409, 'CASE_STATE_CHANGED')]
  );
  await button(page, 'Hãng chấp nhận một phần').click();
  await button(page, 'Xác nhận').click();
  await expect(page.getByTestId('case-state')).toHaveText('Hãng từ chối');
  const notice = page.getByTestId('decision-stale');
  await expect(notice).toContainText('đã đổi trạng thái');
  await expect(notice).toContainText('corr-CASE_STATE_CHANGED');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await expect(page.getByTestId('case-decisions').getByRole('button')).toHaveText([
    'Gửi bổ sung',
    'Đóng, không thu hồi',
  ]);
  expect(requests).toEqual(['GET', `POST ${PARTIAL}`, 'GET']);
});

test('AC-CAS-03-12: an unknown outcome retries the same decision', async ({ page }) => {
  const requests = await mount(
    page,
    [() => theCase('SUBMITTED')],
    [() => failure(503, 'UNAVAILABLE'), () => theCase('CARRIER_ACCEPTED_PARTIAL')]
  );
  await button(page, 'Hãng chấp nhận một phần').click();
  await button(page, 'Xác nhận').click();
  await expect(page.getByTestId('decision-unknown')).toContainText('corr-UNAVAILABLE');
  await expect(page.getByTestId('case-state')).toHaveText('Đã gửi hãng');
  await button(page, 'Thử lại').click();
  await expect(page.getByTestId('case-state')).toHaveText('Hãng chấp nhận một phần');
  expect(requests).toEqual(['GET', `POST ${PARTIAL}`, `POST ${PARTIAL}`]);
});

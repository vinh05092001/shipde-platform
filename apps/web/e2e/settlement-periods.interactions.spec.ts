import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import {
  ACTOR_ID,
  accountLabel,
  accountOptions,
  closedPeriod,
  openPeriod,
  PERIOD_CLOSED_ID,
  PERIOD_OPEN_ID,
} from './settlement-periods-fixtures';

// FEAT-BAT-03 Slice B2: SettlementPeriodsScreen runs in Chromium against stubbed
// GET /api/v1/audit-periods and POST /api/v1/audit-periods/{id}/{close|reopen} answers.
const ORIGIN = 'http://settlement-periods.test';
const SECRET = 'internal pg error: audit_periods_lock_leak';

const json = (status: number, body: object, correlation: string) => ({
  status,
  contentType: 'application/json',
  headers: { 'x-correlation-id': correlation },
  body: JSON.stringify(body),
});

let script: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { SettlementPeriodsScreen } from './src/features/settlement-periods/SettlementPeriodsScreen';
      window.mountPeriods = () => createRoot(document.getElementById('root')).render(
        <main><h1>Kỳ đối soát</h1><SettlementPeriodsScreen token="session-token" onSession={() => {}} /></main>);`,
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
  await page.route(`${ORIGIN}/api/v1/carrier-accounts/options?*`, (route) =>
    route.fulfill({ json: accountOptions })
  );
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Kỳ đối soát</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
});

test('lists open & closed periods, closes an open period with Idempotency-Key, passes axe', async ({
  page,
}) => {
  let closeKey: string | undefined;
  let releaseClose!: () => void;
  const closeResponse = new Promise<void>((resolve) => {
    releaseClose = resolve;
  });
  await page.route(`${ORIGIN}/api/v1/audit-periods?*`, (route) =>
    route.fulfill(
      json(
        200,
        {
          data: [openPeriod, closedPeriod],
          meta: { correlation_id: 'corr-periods-list', page: 1, page_size: 50 },
        },
        'corr-periods-list'
      )
    )
  );
  await page.route(`${ORIGIN}/api/v1/audit-periods/${PERIOD_OPEN_ID}/close`, async (route) => {
    expect(route.request().method()).toBe('POST');
    closeKey = route.request().headers()['idempotency-key'];
    await closeResponse;
    await route.fulfill(
      json(
        200,
        {
          data: {
            ...openPeriod,
            status: 'CLOSED',
            closed_at: '2026-12-06T08:20:00.000Z',
            closed_by: ACTOR_ID,
          },
          meta: { correlation_id: 'corr-period-close' },
        },
        'corr-period-close'
      )
    );
  });

  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountPeriods: () => void }).mountPeriods());

  await expect(page.getByTestId(`period-${PERIOD_OPEN_ID}`)).toBeVisible();
  await expect(page.getByTestId(`period-${PERIOD_CLOSED_ID}`)).toBeVisible();
  const open = page.getByTestId(`period-${PERIOD_OPEN_ID}`);
  await expect(open.getByTitle(accountLabel)).toBeVisible();
  await expect(
    open.getByText(openPeriod.carrier_account_id, { exact: true }).filter({ visible: true })
  ).toHaveCount(0);

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);

  await page
    .getByTestId(`period-${PERIOD_OPEN_ID}`)
    .getByRole('button', { name: 'Đóng kỳ' })
    .click();
  await expect(page.getByTestId('period-dialog')).toBeVisible();
  await page
    .getByTestId('period-dialog')
    .getByRole('button', { name: /Xác nhận|Đóng kỳ/i })
    .click();
  await expect(page.getByRole('button', { name: 'Đang gửi…' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('period-dialog')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Quay lại' })).toBeDisabled();
  releaseClose();

  const notice = page.getByTestId('period-notice');
  const reference = notice.getByText('corr-period-close', { exact: true });
  await expect(reference).toBeHidden();
  await notice.getByText('Chi tiết kỹ thuật').click();
  await expect(reference).toBeVisible();
  expect(closeKey).toBeTruthy();
});

test('renders closed 403 forbidden error state without leaking server messages', async ({
  page,
}) => {
  await page.route(`${ORIGIN}/api/v1/audit-periods?*`, (route) =>
    route.fulfill(
      json(
        403,
        {
          error: { code: 'FORBIDDEN', message: SECRET, retryable: false },
          meta: { correlation_id: 'corr-periods-403' },
        },
        'corr-periods-403'
      )
    )
  );

  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountPeriods: () => void }).mountPeriods());

  const forbidden = page.getByTestId('state-forbidden');
  const reference = forbidden.getByText('corr-periods-403', { exact: true });
  await expect(reference).toBeHidden();
  await forbidden.getByText('Chi tiết kỹ thuật').click();
  await expect(reference).toBeVisible();
  await expect(page.locator('body')).not.toContainText(SECRET);
});

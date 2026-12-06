import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// FEAT-AUD-04 Slice B2: WeightFindingsPage runs in Chromium against stubbed
// POST /api/v1/carrier-statements/imports/{id}/weight-findings responses.
const ORIGIN = 'http://weight-findings.test';
const IMPORT_ID = '00000000-0000-4000-8000-0000000000e2';
const CARRIER_ACC_ID = '00000000-0000-4000-8000-0000000000a2';
const SHIPMENT_ID = '00000000-0000-4000-8000-000000000052';
const ACTOR_ID = '00000000-0000-4000-8000-000000000012';
const SECRET = 'internal pg error: weight_findings_pkey';

const checkPayload = {
  data: {
    import_id: IMPORT_ID,
    carrier_account_id: CARRIER_ACC_ID,
    line_count: 2,
    counts: {
      WEIGHT_SUSPECTED: 1,
      WITHIN_DECLARED: 1,
      NO_SHIPMENT: 0,
      UNVERIFIABLE: 0,
    },
    findings: [
      {
        row_number: 1,
        waybill: 'GHTK-WGT-001',
        shipment_id: SHIPMENT_ID,
        outcome: 'WEIGHT_SUSPECTED',
        carrier_weight_g: 1500,
        declared_weight_g: 1000,
        excess_weight_g: 500,
      },
    ],
    findings_truncated: false,
    checked_by: ACTOR_ID,
    checked_at: '2026-12-06T08:10:00.000Z',
  },
  meta: { correlation_id: 'corr-weight-201' },
};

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
      import { WeightFindingsPage } from './src/features/weight-findings/WeightFindingsPage';
      import { AuthProvider } from './src/context/AuthContext';
      window.mountWeight = () => createRoot(document.getElementById('root')).render(
        <AuthProvider><main><WeightFindingsPage importId="${IMPORT_ID}" /></main></AuthProvider>);`,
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
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Kiểm tra cân nặng</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Kế toán' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'session-token');
  });
});

test('runs weight check on click, displays suspected excess weight finding, passes axe', async ({
  page,
}) => {
  let calls = 0;
  await page.route(
    `${ORIGIN}/api/v1/carrier-statements/imports/${IMPORT_ID}/weight-findings*`,
    async (route) => {
      expect(route.request().method()).toBe('POST');
      calls += 1;
      await route.fulfill(json(201, checkPayload, 'corr-weight-201'));
    }
  );

  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountWeight: () => void }).mountWeight());

  // Never calls on mount
  await expect(page.getByTestId('weight-run')).toBeVisible();
  expect(calls).toBe(0);

  await page.getByTestId('weight-run').click();
  await expect(page.locator('body')).toContainText('GHTK-WGT-001');
  await expect(page.locator('body')).toContainText('corr-weight-201');
  expect(calls).toBe(1);

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows closed 503 retryable and 403 forbidden states without leaking server messages', async ({
  page,
}) => {
  let attempt = 0;
  await page.route(
    `${ORIGIN}/api/v1/carrier-statements/imports/${IMPORT_ID}/weight-findings*`,
    async (route) => {
      attempt += 1;
      if (attempt === 1) {
        await route.fulfill(
          json(
            503,
            {
              error: { code: 'SERVICE_UNAVAILABLE', message: SECRET, retryable: true },
              meta: { correlation_id: 'corr-weight-503' },
            },
            'corr-weight-503'
          )
        );
        return;
      }
      await route.fulfill(
        json(
          403,
          {
            error: { code: 'FORBIDDEN', message: SECRET, retryable: false },
            meta: { correlation_id: 'corr-weight-403' },
          },
          'corr-weight-403'
        )
      );
    }
  );

  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountWeight: () => void }).mountWeight());

  await page.getByTestId('weight-run').click();
  await expect(page.locator('body')).toContainText('corr-weight-503');
  await expect(page.locator('body')).not.toContainText(SECRET);

  await page.getByTestId('weight-run').click();
  await expect(page.locator('body')).toContainText('corr-weight-403');
  await expect(page.locator('body')).not.toContainText(SECRET);
});

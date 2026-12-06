import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// FEAT-AUD-06 Slice B2: LateDeliveryPage runs in Chromium against stubbed
// POST /api/v1/carrier-statements/imports/{id}/late-delivery-findings?reference_hours=N.
const ORIGIN = 'http://late-delivery.test';
const IMPORT_ID = '00000000-0000-4000-8000-0000000000e1';
const CARRIER_ACC_ID = '00000000-0000-4000-8000-0000000000a1';
const SHIPMENT_ID = '00000000-0000-4000-8000-000000000051';
const ACTOR_ID = '00000000-0000-4000-8000-000000000011';
const SECRET = 'internal pg error: late_delivery_findings_pkey';

const checkPayload = {
  data: {
    import_id: IMPORT_ID,
    carrier_account_id: CARRIER_ACC_ID,
    reference_hours: 48,
    evidence_level: 'SUSPECTED',
    unverified_evidence: ['DELIVERY_POLICY', 'DELAY_CAUSE'],
    line_count: 2,
    counts: {
      LATE_SUSPECTED: 1,
      ON_TIME: 1,
      NOT_DELIVERED: 0,
      NO_SHIPMENT: 0,
      UNVERIFIABLE: 0,
    },
    findings: [
      {
        row_number: 1,
        waybill: 'GHN-LATE-001',
        shipment_id: SHIPMENT_ID,
        outcome: 'LATE_SUSPECTED',
        evidence_level: 'SUSPECTED',
        picked_up_at: '2026-12-01T00:00:00.000Z',
        delivered_at: '2026-12-03T02:00:00.000Z',
        transit_minutes: 3000,
        over_minutes: 120,
        delivery_attempts: 2,
      },
    ],
    findings_truncated: false,
    checked_by: ACTOR_ID,
    checked_at: '2026-12-06T08:00:00.000Z',
  },
  meta: { correlation_id: 'corr-late-201' },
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
      import { LateDeliveryPage } from './src/features/late-delivery/LateDeliveryPage';
      import { AuthProvider } from './src/context/AuthContext';
      window.mountLate = () => createRoot(document.getElementById('root')).render(
        <AuthProvider><main><LateDeliveryPage importId="${IMPORT_ID}" /></main></AuthProvider>);`,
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
      body: '<!doctype html><html lang="vi"><head><title>Kiểm tra giao trễ</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Kế toán' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'session-token');
  });
});

test('validates reference hours client-side, displays 201 late-suspected findings, passes axe', async ({
  page,
}) => {
  const calls: string[] = [];
  await page.route(
    `${ORIGIN}/api/v1/carrier-statements/imports/${IMPORT_ID}/late-delivery-findings*`,
    async (route) => {
      expect(route.request().method()).toBe('POST');
      calls.push(route.request().url());
      await route.fulfill(json(201, checkPayload, 'corr-late-201'));
    }
  );

  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountLate: () => void }).mountLate());

  // Invalid hours (0 or >720) must not call backend
  await page.getByTestId('late-reference').fill('0');
  await page.getByTestId('late-run').click();
  await expect(page.getByTestId('late-invalid')).toBeVisible();
  expect(calls).toHaveLength(0);

  // Valid 48h reference runs check
  await page.getByTestId('late-reference').fill('48');
  await page.getByTestId('late-run').click();
  await expect(page.locator('body')).toContainText('GHN-LATE-001');
  await expect(page.locator('body')).toContainText('corr-late-201');
  expect(calls).toHaveLength(1);
  expect(calls[0]).toContain('reference_hours=48');

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('handles 403 forbidden and 503 unavailable without leaking server messages', async ({
  page,
}) => {
  let attempt = 0;
  await page.route(
    `${ORIGIN}/api/v1/carrier-statements/imports/${IMPORT_ID}/late-delivery-findings*`,
    async (route) => {
      attempt += 1;
      if (attempt === 1) {
        await route.fulfill(
          json(
            503,
            {
              error: { code: 'SERVICE_UNAVAILABLE', message: SECRET, retryable: true },
              meta: { correlation_id: 'corr-late-503' },
            },
            'corr-late-503'
          )
        );
        return;
      }
      await route.fulfill(
        json(
          403,
          {
            error: { code: 'FORBIDDEN', message: SECRET, retryable: false },
            meta: { correlation_id: 'corr-late-403' },
          },
          'corr-late-403'
        )
      );
    }
  );

  await page.addScriptTag({ content: script });
  await page.evaluate(() => (window as unknown as { mountLate: () => void }).mountLate());

  await page.getByTestId('late-reference').fill('48');
  await page.getByTestId('late-run').click();
  await expect(page.locator('body')).toContainText('corr-late-503');
  await expect(page.locator('body')).not.toContainText(SECRET);

  await page.getByTestId('late-run').click();
  await expect(page.locator('body')).toContainText('corr-late-403');
  await expect(page.locator('body')).not.toContainText(SECRET);
});

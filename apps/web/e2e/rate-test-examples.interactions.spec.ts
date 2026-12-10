import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const VERSION_ID = '11111111-1111-4111-8111-111111111111';
const EX_1 = '22222222-2222-4222-8222-222222222222';
const EX_2 = '44444444-4444-4444-8444-444444444444';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const API_MATCH = new RegExp(`/api/v1/rates/versions/${VERSION_ID}/examples`);

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { RateTestExamplesPanel } from './src/features/rate-test-examples/RateTestExamplesPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState(null, '', '/reconciliation/rates/versions/${VERSION_ID}/examples');
  createRoot(document.getElementById('root')).render(
    <AuthProvider><AppShell defaultOpen><RateTestExamplesPanel versionId="${VERSION_ID}" /></AppShell></AuthProvider>
  );
};`;

registerLedgerHarness(APP);

test('lists re-run examples, adds a DATA_INCOMPLETE example, reloads summary, and passes axe', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const items: Record<string, unknown>[] = [
    {
      example: {
        id: EX_1,
        version_id: VERSION_ID,
        name: 'GX-03 Nội tỉnh 3.2kg',
        zone: 'INTRA_PROVINCE',
        actual_weight_g: 3200,
        dimensions_cm: null,
        expected_total_vnd: 31860,
        created_by: USER_ID,
        created_at: '2026-12-06T02:00:00.000Z',
      },
      calculation: {
        outcome: 'CALCULATED',
        incomplete_reason: null,
        volumetric_g: null,
        chargeable_g: 3200,
        rounded_g: 3500,
        bracket: { up_to_g: 2000, fee_vnd: 22000 },
        extra_steps: { step_g: 500, fee_vnd: 2500, count: 3 },
        fee_vnd: 29500,
        pre_tax_vnd: 29500,
        vat_vnd: 2360,
        total_vnd: 31860,
      },
      passed: true,
    },
  ];

  await serve(
    page,
    (_url, route) => {
      const req = route.request();
      if (req.method() === 'GET') {
        return {
          status: 200,
          json: {
            data: {
              items,
              summary: { total: items.length, passed: items.length, failed: 0 },
            },
            meta: { correlation_id: 'corr-ex-get' },
          },
        };
      }
      if (req.method() === 'POST') {
        const added = {
          example: {
            id: EX_2,
            version_id: VERSION_ID,
            name: 'GX-04 Liên miền vượt cân',
            zone: 'INTER_REGION',
            actual_weight_g: 1400,
            dimensions_cm: null,
            expected_total_vnd: null,
            created_by: USER_ID,
            created_at: '2026-12-06T02:05:00.000Z',
          },
          calculation: {
            outcome: 'DATA_INCOMPLETE',
            incomplete_reason: 'ABOVE_LAST_BRACKET',
            volumetric_g: null,
            chargeable_g: 1400,
            rounded_g: 1500,
            bracket: null,
            extra_steps: null,
            fee_vnd: null,
            pre_tax_vnd: null,
            vat_vnd: null,
            total_vnd: null,
          },
          passed: true,
        };
        items.push(added);
        return {
          status: 201,
          json: {
            data: added,
            meta: { correlation_id: 'corr-ex-post' },
          },
        };
      }
      return { status: 405, json: {} };
    },
    { match: API_MATCH }
  );

  const initial = page.getByTestId(`rate-example-row-${EX_1}`);
  await expect(initial).toBeVisible();
  await expect(initial).toHaveClass(/\bgrid\b/);
  await expect(page.getByTestId('rate-examples-list')).not.toContainText(VERSION_ID);
  await expect(page.getByText('corr-ex-get', { exact: true })).toBeHidden();
  await page
    .getByTestId('rate-examples-list')
    .getByText('Chi tiết kỹ thuật', { exact: true })
    .click();
  await expect(page.getByTestId('rate-examples-list')).toContainText('corr-ex-get');
  await expect(page.getByTestId('rate-examples-summary')).toContainText('1');

  await page.getByLabel('Tên ví dụ (duy nhất trong phiên bản)').fill('GX-04 Liên miền vượt cân');
  await page.getByLabel('Vùng tuyến').selectOption('INTER_REGION');
  await page.getByLabel('Cân nặng thực tế (g)').fill('1400');
  await page.getByLabel(/Kỳ vọng không tính được giá/).check();
  await page.getByTestId('rate-example-submit').click();

  const added = page.getByTestId(`rate-example-row-${EX_2}`);
  await expect(added).toBeVisible();
  await expect(added).toContainText('Thiếu dữ liệu');
  await expect(added).not.toContainText('DATA_INCOMPLETE');
  await expect(page.getByTestId('rate-examples-summary')).toContainText('2');

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await expect(
    page.getByText('Bạn chưa có quyền xem bộ ví dụ kiểm thử của biểu giá.')
  ).toBeVisible();
  await expect(page.locator('body')).not.toContainText('reconciliation:view_contract_rates');
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('handles 401 session expiry cleanly', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
});

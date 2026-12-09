import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const MERCHANT_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';
const API_MATCH = new RegExp(`/api/v1/admin/shops/${MERCHANT_ID}/tracking-reconciliation$`);

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { TrackingReconciliationPanel } from './src/features/tracking-reconciliation/TrackingReconciliationPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState(null, '', '/admin/tracking-reconciliation');
  createRoot(document.getElementById('root')).render(
    <AuthProvider><AppShell defaultOpen><TrackingReconciliationPanel /></AppShell></AuthProvider>
  );
};`;

registerLedgerHarness(APP);

test('runs body-free tracking reconciliation, displays run counts and outcomes, and passes axe', async ({
  page,
}) => {
  let receivedBody: string | null = 'UNSET';
  let receivedContentType: string | undefined;

  await serve(
    page,
    (_url, route) => {
      const req = route.request();
      expect(req.method()).toBe('POST');
      receivedBody = req.postData();
      receivedContentType = req.headers()['content-type'];
      return {
        status: 200,
        json: {
          data: {
            merchant_id: MERCHANT_ID,
            run_id: RUN_ID,
            expedited: 5,
            seeded: 2,
            claimed: 7,
            stored: 14,
            unmapped: 1,
            lost: 0,
            outcomes: { SUCCEEDED: 6, FINAL: 1 },
          },
          meta: { correlation_id: 'corr-trk02-run' },
        },
      };
    },
    { match: API_MATCH }
  );

  await page.getByLabel('Mã cửa hàng (merchant_id UUID)').fill(MERCHANT_ID);
  await page.getByRole('button', { name: 'Chạy đối soát vận trình' }).click();

  await expect(page.getByText(`run_id: ${RUN_ID}`)).toBeVisible();
  await expect(page.getByText('Thành công (SUCCEEDED)')).toBeVisible();
  expect(receivedBody).toBeNull();
  expect(receivedContentType).toBeUndefined();

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows safe 403 panel for non-platform-admin users without echoing raw server text', async ({
  page,
}) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });
  await page.getByLabel('Mã cửa hàng (merchant_id UUID)').fill(MERCHANT_ID);
  await page.getByRole('button', { name: 'Chạy đối soát vận trình' }).click();

  await expect(page.getByText(/PLATFORM_ADMIN/i)).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });
  await page.getByLabel('Mã cửa hàng (merchant_id UUID)').fill(MERCHANT_ID);
  await page.getByRole('button', { name: 'Chạy đối soát vận trình' }).click();

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('a rejected shop id marks and focuses the field without a request', async ({ page }) => {
  const sent: string[] = [];
  await serve(
    page,
    (_url, route) => {
      sent.push(route.request().method());
      return { status: 404, json: {} };
    },
    { match: /\/tracking-reconciliation/ }
  );

  const field = page.getByLabel('Mã cửa hàng (merchant_id UUID)');
  await page.getByRole('button', { name: 'Chạy đối soát vận trình' }).click();
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect(field).toHaveAttribute('aria-describedby', 'trk02-merchant-id-error');
  await expect(page.locator('#trk02-merchant-id-error')).toHaveAttribute('role', 'alert');
  await expect(field).toBeFocused();
  await field.fill('not-a-uuid');
  await expect(field).not.toHaveAttribute('aria-invalid', 'true');
  expect(sent).toEqual([]);
});

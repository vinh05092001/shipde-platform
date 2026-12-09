import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const SHIPMENT_ID = '22222222-2222-4222-8222-222222222222';
const ORDER_ID = '33333333-3333-4333-8333-333333333333';
const CID = '44444444-4444-4444-8444-444444444444';

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { SecondaryWaybillMatchPanel } from './src/features/secondary-waybill-match/SecondaryWaybillMatchPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/waybill-matches');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        AppShell,
        { defaultOpen: true },
        React.createElement(SecondaryWaybillMatchPanel)
      )
    )
  );
};`;

registerLedgerHarness(APP);

const API_MATCH = /\/api\/v1\/waybill-matches/;

test('resolves SECONDARY_EXACT match by source_order_id, shows AMBIGUOUS_CANDIDATES safely, and passes axe', async ({
  page,
}) => {
  await serve(
    page,
    (url) => {
      const orderId = url.searchParams.get('source_order_id');
      if (orderId === 'DH-2026-001') {
        return {
          status: 200,
          json: {
            data: {
              carrier_account_id: ACCOUNT_ID,
              normalized_waybill: 'GHNREISSUE1',
              normalization_version: 1,
              source_order_id: 'DH-2026-001',
              rule: 'SECONDARY_EXACT',
              status: 'MATCHED',
              reason: null,
              shipment: {
                id: SHIPMENT_ID,
                order_id: ORDER_ID,
                order_code: 'DH-2026-001',
                carrier_code: 'GHN',
                tracking_code: 'GHNORIG001',
                current_status: 'DELIVERED',
              },
            },
            meta: { correlation_id: CID },
          },
        };
      }
      return {
        status: 200,
        json: {
          data: {
            carrier_account_id: ACCOUNT_ID,
            normalized_waybill: 'GHNREISSUE1',
            normalization_version: 1,
            source_order_id: orderId,
            rule: 'SECONDARY_EXACT',
            status: 'AMBIGUOUS',
            reason: 'AMBIGUOUS_CANDIDATES',
            shipment: null,
          },
          meta: { correlation_id: CID },
        },
      };
    },
    { match: API_MATCH }
  );

  await page.getByLabel('Tài khoản HVC', { exact: true }).selectOption(ACCOUNT_ID);
  await page.getByLabel(/Mã vận đơn/).fill('GHNREISSUE1');
  await page.getByLabel(/Mã đơn hàng nguồn/).fill('DH-2026-001');
  await page.getByRole('button', { name: 'Kiểm tra đối khớp' }).click();

  await expect(page.getByText('Quy tắc phụ: SECONDARY_EXACT')).toBeVisible();
  await expect(page.getByText(/Đã khớp duy nhất vận đơn GHNORIG001/)).toBeVisible();

  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations).toEqual([]);

  await page.getByLabel(/Mã đơn hàng nguồn/).fill('DH-RESHIP-2');
  await page.getByRole('button', { name: 'Kiểm tra đối khớp' }).click();
  await expect(page.getByText('AMBIGUOUS_CANDIDATES')).toBeVisible();
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await page.getByLabel('Tài khoản HVC', { exact: true }).selectOption(ACCOUNT_ID);
  await page.getByLabel(/Mã vận đơn/).fill('GHN999');
  await page.getByRole('button', { name: 'Kiểm tra đối khớp' }).click();

  await expect(page.getByText(/reconciliation:run_review_audit/)).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await page.getByLabel('Tài khoản HVC', { exact: true }).selectOption(ACCOUNT_ID);
  await page.getByLabel(/Mã vận đơn/).fill('GHN999');
  await page.getByRole('button', { name: 'Kiểm tra đối khớp' }).click();

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('rejected submit marks and focuses the first invalid field without calling the API', async ({
  page,
}) => {
  let calls = 0;
  await serve(
    page,
    () => {
      calls += 1;
      return { status: 500, json: {} };
    },
    { match: API_MATCH }
  );

  const account = page.getByLabel('Tài khoản HVC', { exact: true });
  const waybill = page.getByLabel('Mã vận đơn (Waybill)');
  const submit = page.getByRole('button', { name: 'Kiểm tra đối khớp' });

  await submit.click();
  await expect(page.locator('#waybill-match-form-error')).toHaveText(
    'Vui lòng nhập mã tài khoản HVC (UUID hợp lệ).'
  );
  await expect(account).toHaveAttribute('aria-invalid', 'true');
  await expect(account).toHaveAttribute('aria-describedby', 'waybill-match-form-error');
  await expect(account).toBeFocused();

  await account.selectOption(ACCOUNT_ID);
  await expect(account).not.toHaveAttribute('aria-invalid', 'true');
  await submit.click();
  await expect(waybill).toHaveAttribute('aria-invalid', 'true');
  await expect(waybill).toBeFocused();
  await expect(account).not.toHaveAttribute('aria-invalid', 'true');
  expect(calls).toBe(0);
});

import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { ShipmentCarrierSwitchPlan } from '@shipde/contracts';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

const SHIPMENT_ID = '11111111-2222-4333-8444-555555555555';
const CURRENT_ACC = '22222222-3333-4444-8555-666666666666';
const TARGET_ACC_1 = '33333333-4444-4555-8666-777777777777';
const TARGET_ACC_2 = '44444444-5555-4666-8777-888888888888';

const options = {
  list: `/api/v1/shipments/${SHIPMENT_ID}/carrier-switch`,
  at: `/shipments/${SHIPMENT_ID}/carrier-switch`,
};

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import { ShipmentCarrierSwitchScreen } from './src/features/carrier-switch/ShipmentCarrierSwitchScreen';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><ShipmentCarrierSwitchScreen shipmentId="${SHIPMENT_ID}" /></AppShell></AuthProvider>);
  };
`);

function plan(over: Partial<ShipmentCarrierSwitchPlan> = {}): ShipmentCarrierSwitchPlan {
  return {
    shipment_id: SHIPMENT_ID,
    shipment_version: 2,
    carrier_account_id: CURRENT_ACC,
    carrier_code: 'GHN',
    status: 'PICKING',
    stage: 'BEFORE_PICKUP',
    switchable: true,
    blocked_reason: null,
    accounts: [
      { account_id: TARGET_ACC_1, carrier_code: 'GHTK', outcome: 'READY' },
      { account_id: TARGET_ACC_2, carrier_code: 'JT', outcome: 'CARRIER_UNSUPPORTED' },
    ],
    ...over,
  };
}

const ok = (data: ShipmentCarrierSwitchPlan, correlationId = 'switch-ok') => ({
  status: 200,
  json: { data, meta: { correlation_id: correlationId } },
});

test('offers Đổi hãng when switchable and passes a11y', async ({ page }) => {
  await serve(page, () => ok(plan()), options);

  await expect(page.getByTestId('switch-eligibility-badge')).toHaveText('Có thể đổi hãng');
  await expect(page.getByTestId('switch-action-panel')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Đổi hãng' })).toBeEnabled();
  await expect(page.getByTestId('switch-blocked-reason')).toHaveCount(0);

  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByRole('button', { name: 'Đổi hãng' }).click();
  await expect(page.getByTestId('switch-command-pending-note')).toBeVisible();
});

test('hides Đổi hãng and displays Vietnamese reason after pickup', async ({ page }) => {
  await serve(
    page,
    () =>
      ok(
        plan({
          status: 'IN_TRANSIT',
          stage: 'AFTER_PICKUP',
          switchable: false,
          blocked_reason: 'AFTER_PICKUP',
          accounts: [],
        })
      ),
    options
  );

  await expect(page.getByTestId('switch-eligibility-badge')).toHaveText('Không thể đổi hãng');
  await expect(page.getByTestId('switch-blocked-reason')).toContainText('Đã bàn giao cho hãng');
  await expect(page.getByRole('button', { name: 'Đổi hãng' })).toHaveCount(0);
});

test('shows 404 not-found panel with correlation ID and no raw detail', async ({ page }) => {
  allow(page, 404);
  await serve(page, () => failure(404, 'RESOURCE_NOT_FOUND'), options);
  const panel = page.getByTestId('state-not-found');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('corr-404');
  await expect(panel).not.toContainText(SECRET);
});

test('403 shows forbidden panel and 401 ends session cleanly', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), options);
  await expect(page.getByTestId('state-forbidden')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Đổi hãng' })).toHaveCount(0);
});

test('401 ends session and displays sign-in recovery', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'UNAUTHORIZED'), options);
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText('corr-401')).toBeVisible();
});

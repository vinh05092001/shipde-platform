import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { AuditDashboard } from '@shipde/contracts';
import { RULE_CODES } from '../src/features/audit-findings/findings-api';
import { SHIPMENT_STATUS_LABEL } from '../src/features/exceptions/labels';
import { allow, failure, registerLedgerHarness, serve } from './cod-ledger-harness';

const options = { list: '/api/v1/audit-dashboard', at: '/reconciliation/audit-dashboard' };
registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import AuditDashboard from './src/app/reconciliation/audit-dashboard/page';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><AuditDashboard /></AppShell></AuthProvider>);
  };
`);

function dashboard(): AuditDashboard {
  return {
    data_quality: {
      statement_rows: { matched_exact: 41, matched_fuzzy: 8, unmatched: 4, ambiguous: 2 },
      import_lines: { valid: 54, warning: 3, error: 1 },
    },
    shipment_statuses: (
      Object.keys(SHIPMENT_STATUS_LABEL) as AuditDashboard['shipment_statuses'][number]['status'][]
    ).map((status) => ({ status, count: status === 'DELIVERED' ? 48 : 0 })),
    findings: RULE_CODES.map((type) => ({ type, open_count: 3, closed_count: 6 })),
    money_levels: {
      suspected: { count: 7, amount_vnd: 380000 },
      verified: { count: 4, amount_vnd: 240000 },
      carrier_accepted: { count: 3, amount_vnd: 170000 },
      bank_received: { count: 1, amount_vnd: 95000 },
    },
  };
}
const reply = (data: AuditDashboard) => ({
  json: { data, meta: { correlation_id: 'audit-summary' } },
});

test('shows separate evidence levels and scoped counts', async ({ page }) => {
  const requests = await serve(page, () => reply(dashboard()), options);
  const evidence = page.getByRole('region', { name: 'Tiền theo mức chứng cứ' });
  await expect(evidence).toBeVisible();
  expect(requests.map((url) => url.search)).toEqual(['']);
  for (const amount of ['380.000 ₫', '240.000 ₫', '170.000 ₫', '95.000 ₫']) {
    await expect(evidence.getByText(amount, { exact: true })).toBeVisible();
  }
  await expect(evidence.getByText('885.000 ₫')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Chất lượng dữ liệu' })).toContainText('41');
  await expect(page.getByRole('row', { name: /Đã giao/ })).toContainText('48');
  await expect(page.getByRole('row', { name: /Lệch khối lượng/ })).toContainText('3');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('scoped data hides account-wide statement quality', async ({ page }) => {
  await serve(page, () => reply({ ...dashboard(), data_quality: null }), options);
  await expect(
    page.getByText('Chỉ hiển thị dữ liệu bảng kê khi bạn có quyền trên toàn cửa hàng.')
  ).toBeVisible();
  await expect(page.getByText('Khớp chính xác')).toHaveCount(0);
  await expect(page.getByText('95.000 ₫', { exact: true })).toBeVisible();
});

test('drops invalid fractional currency and retries safely', async ({ page }) => {
  let first = true;
  await serve(
    page,
    () => {
      const data = dashboard();
      if (first) data.money_levels.bank_received.amount_vnd = 95000.5;
      first = false;
      return reply(data);
    },
    options
  );
  await expect(page.getByTestId('state-error')).toBeVisible();
  await expect(page.getByText('380.000 ₫')).toHaveCount(0);
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByText('95.000 ₫')).toBeVisible();
});

test('403 shows the permission state and no data', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), options);
  await expect(page.getByTestId('state-forbidden')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Tiền theo mức chứng cứ' })).toHaveCount(0);
});

test('401 ends the session and displays sign-in recovery', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'UNAUTHORIZED'), options);
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Tiền theo mức chứng cứ' })).toHaveCount(0);
});

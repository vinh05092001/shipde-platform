import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const SNAPSHOT_ID = '11111111-1111-4111-8111-111111111111';
const ORDER_ID = '22222222-2222-4222-8222-222222222222';
const ACCOUNT_ID = '33333333-3333-4333-8333-333333333333';
const ACTOR_ID = '44444444-4444-4444-8444-444444444444';
const REQ_SHA = 'a'.repeat(64);
const RES_SHA = 'b'.repeat(64);

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { QuoteSnapshotPanel } from './src/features/quote-snapshots/QuoteSnapshotPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/shipping-options/quote-snapshots/${SNAPSHOT_ID}');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        AppShell,
        { defaultOpen: true },
        React.createElement(QuoteSnapshotPanel, { snapshotId: '${SNAPSHOT_ID}' })
      )
    )
  );
};`;

registerLedgerHarness(APP);

const API_MATCH = new RegExp(`/api/v1/quote-snapshots/${SNAPSHOT_ID}$`);

test('renders VERIFIED masked snapshot with SHA-256 digests, PII mask notice, and passes axe', async ({
  page,
}) => {
  await serve(
    page,
    () => ({
      status: 200,
      json: {
        data: {
          id: SNAPSHOT_ID,
          order_id: ORDER_ID,
          carrier_account_id: ACCOUNT_ID,
          carrier_code: 'GHN',
          service_code: 'STANDARD',
          request: { body: null, sha256: REQ_SHA },
          response: { body: null, sha256: RES_SHA },
          normalized: { total_payable_vnd: 28000, state: 'AVAILABLE' },
          total_payable_vnd: 28000,
          fee_catalog_revision: '2026.12',
          adapter_version: 'ghn-v2.1',
          received_at: '2026-12-05T10:00:00.000Z',
          expires_at: '2026-12-05T10:30:00.000Z',
          expiry_source: 'PROVIDER',
          captured_by: ACTOR_ID,
          captured_at: '2026-12-05T10:00:02.000Z',
          integrity: 'VERIFIED',
        },
        meta: { correlation_id: 'corr-qsnap-1' },
      },
    }),
    { match: API_MATCH }
  );

  await expect(page.getByRole('heading', { name: 'GHN · Giao tiêu chuẩn' })).toBeVisible();
  await expect(page.getByText(/Toàn vẹn bằng chứng đã xác minh:/)).toBeVisible();
  await expect(page.getByText(/28\.000\s*[₫đ]/).first()).toBeVisible();
  await expect(page.getByText(`SHA-256: ${REQ_SHA}`)).toBeVisible();
  await expect(page.getByRole('note')).toContainText('chưa có quyền xem thông tin người nhận');
  await expect(page.getByText('Đã ẩn nội dung', { exact: true })).toHaveCount(2);
  await expect(page.getByText(`SHA-256: ${RES_SHA}`)).toBeVisible();
  await expect(page.getByText(SNAPSHOT_ID, { exact: true })).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(page.getByText(SNAPSHOT_ID, { exact: true })).toBeVisible();
  await expect(page.getByText('corr-qsnap-1', { exact: true })).toBeVisible();

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
});

test('shows MISMATCH integrity alert when hashes do not match', async ({ page }) => {
  await serve(
    page,
    () => ({
      status: 200,
      json: {
        data: {
          id: SNAPSHOT_ID,
          order_id: ORDER_ID,
          carrier_account_id: ACCOUNT_ID,
          carrier_code: 'GHN',
          service_code: 'STANDARD',
          request: { body: '{"weight":1000}', sha256: REQ_SHA },
          response: { body: '{"fee":28000}', sha256: RES_SHA },
          normalized: { total_payable_vnd: 28000, state: 'AVAILABLE' },
          total_payable_vnd: 28000,
          fee_catalog_revision: '2026.12',
          adapter_version: 'ghn-v2.1',
          received_at: '2026-12-05T10:00:00.000Z',
          expires_at: '2026-12-05T10:30:00.000Z',
          expiry_source: 'PROVIDER',
          captured_by: ACTOR_ID,
          captured_at: '2026-12-05T10:00:02.000Z',
          integrity: 'MISMATCH',
        },
        meta: { correlation_id: 'corr-qsnap-2' },
      },
    }),
    { match: API_MATCH }
  );

  const alert = page.getByRole('alert');
  await expect(alert).toContainText('Cảnh báo sai lệch toàn vẹn');
  await expect(alert).toContainText('Không dùng bản ghi này làm căn cứ tranh chấp cước phí.');
  const exchange = page.getByRole('region', { name: 'Bằng chứng trao đổi với hãng' });
  await expect(exchange.getByText('{"weight":1000}', { exact: true })).toBeHidden();
  await exchange.getByText('Xem nội dung gốc', { exact: true }).first().click();
  await expect(exchange.getByText('{"weight":1000}', { exact: true })).toBeVisible();
  await exchange.getByText('Xem nội dung gốc', { exact: true }).nth(1).click();
  await expect(exchange.getByText('{"fee":28000}', { exact: true })).toBeVisible();
  await page.getByText('Xem bản dữ liệu chuẩn hóa', { exact: true }).click();
  await expect(page.getByRole('region', { name: 'Dữ liệu báo giá chuẩn hóa' })).toContainText(
    '"total_payable_vnd": 28000'
  );
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

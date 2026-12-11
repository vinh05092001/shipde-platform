import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { applyAuditStyles } from './audit-log-fixtures';
import {
  LEDGER_SESSION_ID,
  REPLACEMENT_SESSION_REFERENCE,
  allow,
  failure,
  registerLedgerHarness,
  SECRET,
  serve,
} from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import Page from './src/app/reconciliation/audit-runs/page';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/audit-runs');
  createRoot(document.getElementById('root')).render(
    React.createElement(AuthProvider, null, React.createElement(AppShell, { defaultOpen: true }, React.createElement(Page)))
  );
};`;

registerLedgerHarness(APP);

const SHIPMENT_ID = '11111111-1111-4111-8111-111111111111';
const RUN_1_ID = '22222222-2222-4222-8222-222222222222';
const RUN_2_ID = '33333333-3333-4333-8333-333333333333';
const ORDER_ID = '44444444-4444-4444-8444-444444444444';
const ACCOUNT_ID = '55555555-5555-4555-8555-555555555555';
const RATE_CARD_ID = '66666666-6666-4666-8666-666666666666';
const ACTOR_ID = '77777777-7777-4777-8777-777777777777';

const API_MATCH = /\/api\/v1\/(shipments\/[^/]+\/audit-runs|audit-runs\/[^/]+)$/;

function makeRun(runNumber: number, amount: number, previousRunId: string | null) {
  return {
    id: runNumber === 1 ? RUN_1_ID : RUN_2_ID,
    shipment_id: SHIPMENT_ID,
    run_number: runNumber,
    previous_run_id: previousRunId,
    rule_set: 'EXPECTED_BASE_FREIGHT',
    rule_version: 1,
    input_snapshot_hash: (runNumber === 1 ? 'a' : 'b').repeat(64),
    created_by: ACTOR_ID,
    created_at: `2026-12-05T10:0${runNumber}:00.000Z`,
    inputs: {
      shipment: {
        id: SHIPMENT_ID,
        tracking_code: 'GHN888999',
        carrier_code: 'GHN',
        carrier_account_id: ACCOUNT_ID,
        created_at: '2026-12-05T09:00:00.000Z',
        declared_weight_g: 800,
        charged_weight_g: 1000,
        dimensions: { length: 20, width: 15, height: 10 },
      },
      origin: { warehouse_id: 'wh-1', province: '79' },
      destination: { order_id: ORDER_ID, province: '01' },
      route_type: 'INTER_PROVINCE',
    },
    rules: {
      rule_set: 'EXPECTED_BASE_FREIGHT',
      rule_version: 1,
      rate_date: '2026-12-05',
      rate_cards: [
        {
          id: RATE_CARD_ID,
          version: runNumber,
          effective_from: '2026-01-01',
          effective_to: null,
          volumetric_divisor: 5000,
        },
      ],
      tiers: [
        {
          weight_from_g: 0,
          weight_to_g: 1000,
          base_fee: amount,
          step_fee: 5000,
          step_weight_g: 500,
        },
      ],
    },
    result: {
      shipment_id: SHIPMENT_ID,
      carrier_code: 'GHN',
      tracking_code: 'GHN888999',
      status: 'CALCULATED',
      reasons: [],
      authoritative: false,
      rate_card: {
        id: RATE_CARD_ID,
        version: runNumber,
        effective_from: '2026-01-01',
        effective_to: null,
        volumetric_divisor: 5000,
      },
      route_type: 'INTER_PROVINCE',
      weight: {
        basis: 'CARRIER_CHARGED',
        chargeable_g: 1000,
        carrier_charged_g: 1000,
        declared_g: 800,
        volumetric_g: 600,
      },
      components: [
        {
          code: 'BASE_FREIGHT',
          amount,
          tier: {
            weight_from_g: 0,
            weight_to_g: 1000,
            base_fee: amount,
            step_fee: 5000,
            step_weight_g: 500,
            steps: 0,
          },
        },
      ],
      uncovered_components: ['SURCHARGE', 'COD_FEE', 'VAT'],
      expected_total: amount,
    },
  };
}

test('creates run #1, creates linked rerun #2 with fresh key, walks back to immutable run #1, and passes axe', async ({
  page,
}) => {
  let postCount = 0;
  const seenKeys: string[] = [];

  await serve(
    page,
    (url, route) => {
      const method = route.request().method();
      if (method === 'POST' && url.pathname === `/api/v1/shipments/${SHIPMENT_ID}/audit-runs`) {
        expect(route.request().postData()).toBeNull();
        const key = route.request().headers()['idempotency-key'];
        expect(key).toMatch(/^[!-~]{16,128}$/);
        seenKeys.push(key);
        postCount += 1;
        const run = postCount === 1 ? makeRun(1, 28000, null) : makeRun(2, 32000, RUN_1_ID);
        return {
          status: 201,
          json: { data: run, meta: { correlation_id: `corr-post-${postCount}` } },
        };
      }
      if (method === 'GET' && url.pathname === `/api/v1/audit-runs/${RUN_1_ID}`) {
        return {
          status: 200,
          json: { data: makeRun(1, 28000, null), meta: { correlation_id: 'corr-get-1' } },
        };
      }
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    { match: API_MATCH }
  );

  await page.getByLabel('Mã vận đơn cần kiểm toán').fill(SHIPMENT_ID);
  await page.getByRole('button', { name: 'Chạy kiểm toán' }).click();

  await expect(page.getByText('Lần chạy #1 — GHN888999')).toBeVisible();
  await expect(page.getByText('Tạo mới', { exact: true })).toBeVisible();
  await expect(page.getByText(/28\.000\s*[₫đ]/).first()).toBeVisible();
  const note = page.getByRole('note');
  await expect(note).toContainText('chưa phải căn cứ đối soát chính thức');
  await expect(note).not.toContainText('BR-RATE-02');
  const rateCardReference = page.getByText(RATE_CARD_ID, { exact: true });
  await expect(rateCardReference).toBeHidden();
  await page.getByText('Mã bảng giá', { exact: true }).click();
  await expect(rateCardReference).toBeVisible();
  await expect(page.getByText('Phiên bản v1')).toBeVisible();
  await expect(page.getByText('2026-01-01')).toBeVisible();

  await page.getByRole('button', { name: 'Chuẩn bị chạy lại với khóa mới' }).click();
  await expect(page.locator('#audit-idempotency-key')).toBeFocused();
  await expect(page.getByRole('status')).toContainText('Idempotency-Key');
  await page.getByRole('button', { name: 'Chạy kiểm toán' }).click();

  await expect(page.getByText('Lần chạy #2 — GHN888999')).toBeVisible();
  await expect(page.getByText('Phiên bản v2')).toBeVisible();
  await expect(page.getByText(/32\.000\s*[₫đ]/).first()).toBeVisible();
  expect(seenKeys).toHaveLength(2);
  expect(seenKeys[0]).not.toBe(seenKeys[1]);

  await page.getByRole('button', { name: 'Xem lần chạy trước (#1)' }).click();
  await expect(page.getByText('Lần chạy #1 — GHN888999')).toBeVisible();
  await expect(page.getByText('Phiên bản v1')).toBeVisible();
  await expect(page.getByText(/28\.000\s*[₫đ]/).first()).toBeVisible();

  // Verify keyboard focus visibility on form input via Tab
  const shipmentInput = page.locator('#audit-shipment-id');
  await shipmentInput.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(shipmentInput).toBeFocused();
  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
});

test('shows safe Vietnamese warnings on 409 IDEMPOTENCY_CONFLICT and 403 without echoing server text', async ({
  page,
}) => {
  allow(page, 409, 403);
  let attempt = 0;

  await serve(
    page,
    () => {
      attempt += 1;
      if (attempt === 1) return failure(409, 'IDEMPOTENCY_CONFLICT');
      return failure(403, 'FORBIDDEN');
    },
    { match: API_MATCH }
  );

  await page.getByLabel('Mã vận đơn cần kiểm toán').fill(SHIPMENT_ID);
  await page.getByRole('button', { name: 'Chạy kiểm toán' }).click();

  await expect(
    page.getByText(/Khóa chống trùng \(Idempotency-Key\) này đã được dùng/)
  ).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);

  await page.getByLabel('Mã lần chạy kiểm toán').fill(RUN_1_ID);
  await page.getByRole('button', { name: 'Xem bản ghi' }).click();

  await expect(
    page.getByText('Tài khoản không có đủ quyền chạy kiểm toán và xem bảng giá hợp đồng.')
  ).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server details', async ({ page }) => {
  allow(page, 401);

  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await page.getByLabel('Mã lần chạy kiểm toán').fill(RUN_1_ID);
  await page.getByRole('button', { name: 'Xem bản ghi' }).click();

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('marks and focuses the rejected field on an invalid submit, then clears the mark', async ({
  page,
}) => {
  let apiCalls = 0;
  await serve(
    page,
    () => {
      apiCalls += 1;
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    { match: API_MATCH }
  );

  const shipment = page.getByLabel('Mã vận đơn cần kiểm toán');
  await page.getByRole('button', { name: 'Chạy kiểm toán' }).click();
  await expect(page.getByText('Mã vận đơn cần kiểm toán không đúng định dạng.')).toBeVisible();
  await expect(shipment).toHaveAttribute('aria-invalid', 'true');
  await expect(shipment).toHaveAttribute('aria-describedby', 'audit-run-form-error');
  await expect(shipment).toBeFocused();
  await shipment.fill(SHIPMENT_ID);
  await expect(shipment).not.toHaveAttribute('aria-invalid', 'true');

  const runId = page.getByLabel('Mã lần chạy kiểm toán');
  await page.getByRole('button', { name: 'Xem bản ghi' }).click();
  await expect(runId).toHaveAttribute('aria-invalid', 'true');
  await expect(runId).toHaveAttribute('aria-describedby', 'audit-run-lookup-error');
  await expect(runId).toBeFocused();
  expect(apiCalls).toBe(0);
});

test('binds the audit to the active screen session even if storage has a replacement', async ({
  page,
}) => {
  const requestBindings: string[] = [];
  await serve(
    page,
    (url, route) => {
      if (
        route.request().method() === 'POST' &&
        url.pathname === `/api/v1/shipments/${SHIPMENT_ID}/audit-runs`
      ) {
        requestBindings.push(route.request().headers()['x-shipde-session'] ?? '');
        return {
          status: 201,
          json: { data: makeRun(1, 28000, null), meta: { correlation_id: 'corr-token-bind' } },
        };
      }
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    { match: API_MATCH }
  );

  await expect(page.getByLabel('Mã vận đơn cần kiểm toán')).toBeVisible();
  await page.evaluate((replacement) => {
    window.localStorage.setItem('shipde_session_ref', replacement);
  }, REPLACEMENT_SESSION_REFERENCE);

  await page.getByLabel('Mã vận đơn cần kiểm toán').fill(SHIPMENT_ID);
  await page.getByRole('button', { name: 'Chạy kiểm toán' }).click();

  await expect.poll(() => requestBindings).toEqual([LEDGER_SESSION_ID]);
});

test('runs the audit and passes axe at 390px', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await applyAuditStyles(page);
  await serve(
    page,
    (url, route) => {
      if (
        route.request().method() === 'POST' &&
        url.pathname === `/api/v1/shipments/${SHIPMENT_ID}/audit-runs`
      ) {
        return {
          status: 201,
          json: { data: makeRun(2, 32000, RUN_1_ID), meta: { correlation_id: 'corr-mobile-2' } },
        };
      }
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    { match: API_MATCH }
  );

  await page.getByLabel('Mã vận đơn cần kiểm toán').fill(SHIPMENT_ID);
  await page.getByRole('button', { name: 'Chạy kiểm toán' }).click();
  await expect(page.getByText('Lần chạy #2 — GHN888999')).toBeVisible();
  const tiers = page.getByRole('region', { name: 'Bậc cước đã chụp' });
  await expect(tiers.getByRole('row').nth(1)).toHaveCSS('display', 'grid');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
});

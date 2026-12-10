import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const IMPORT_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const SHIPMENT_ID = '33333333-3333-4333-8333-333333333333';
const ACTOR_ID = '44444444-4444-4444-8444-444444444444';

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { CodFindingsPanel } from './src/features/cod-findings/CodFindingsPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/imports/${IMPORT_ID}/cod-findings');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        AppShell,
        { defaultOpen: true },
        React.createElement(CodFindingsPanel, { importId: '${IMPORT_ID}' })
      )
    )
  );
};`;

registerLedgerHarness(APP);

const API_MATCH = new RegExp(`/api/v1/carrier-statements/imports/${IMPORT_ID}/cod-findings`);

async function runAndFilter(page: Page, mobile: boolean) {
  await page.setViewportSize({ width: mobile ? 390 : 1440, height: 900 });
  allow(page, 409);
  let checked = false;

  await serve(
    page,
    (url, route) => {
      const method = route.request().method();
      if (method === 'GET') {
        if (!checked) return failure(409, 'COD_CHECK_NOT_RUN');
        const outcome = url.searchParams.get('outcome');
        const allItems = [
          {
            row_number: 1,
            waybill: 'GHN111',
            shipment_id: SHIPMENT_ID,
            shipment_status: 'DELIVERED',
            outcome: 'COD_SHORT',
            carrier_cod_vnd: 200000,
            expected_cod_vnd: 250000,
            difference_vnd: -50000,
            suspected_amount_vnd: 50000,
          },
          {
            row_number: 2,
            waybill: 'GHN999',
            shipment_id: null,
            shipment_status: null,
            outcome: 'NO_SHIPMENT',
            carrier_cod_vnd: 100000,
            expected_cod_vnd: null,
            difference_vnd: null,
            suspected_amount_vnd: null,
          },
        ];
        const items = outcome ? allItems.filter((item) => item.outcome === outcome) : allItems;
        return {
          status: 200,
          json: {
            data: {
              import_id: IMPORT_ID,
              carrier_account_id: ACCOUNT_ID,
              outcome,
              items,
              next_cursor: null,
            },
            meta: { correlation_id: 'corr-cod-list' },
          },
        };
      }
      if (method === 'POST') {
        expect(route.request().postData()).toBeNull();
        checked = true;
        return {
          status: 201,
          json: {
            data: {
              import_id: IMPORT_ID,
              carrier_account_id: ACCOUNT_ID,
              line_count: 2,
              counts: { MATCHED: 0, COD_SHORT: 1, COD_OVER: 0, NO_SHIPMENT: 1, UNVERIFIABLE: 0 },
              findings: [
                {
                  row_number: 1,
                  waybill: 'GHN111',
                  shipment_id: SHIPMENT_ID,
                  shipment_status: 'DELIVERED',
                  outcome: 'COD_SHORT',
                  carrier_cod_vnd: 200000,
                  expected_cod_vnd: 250000,
                  difference_vnd: -50000,
                  suspected_amount_vnd: 50000,
                },
              ],
              findings_truncated: false,
              checked_by: ACTOR_ID,
              checked_at: '2026-12-05T10:00:00.000Z',
            },
            meta: { correlation_id: 'corr-cod-post' },
          },
        };
      }
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    { match: API_MATCH }
  );

  await expect(
    page.getByRole('heading', { name: 'Bảng kê chưa được chạy kiểm tra COD' })
  ).toBeVisible();
  await expect(page.getByRole('note')).toContainText('chưa phải số tiền đã xác minh');
  await expect(page.getByText('corr-409', { exact: true })).toBeHidden();
  await page.getByRole('button', { name: 'Chạy kiểm tra COD lần đầu' }).click();

  await expect(page.getByText('Vừa chạy kiểm tra', { exact: true })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Khớp COD: 0' })).toHaveAttribute(
    'data-tone',
    'neutral'
  );
  const findings = page.getByRole('region', { name: 'Bảng kết quả đối chiếu COD' });
  const rows = mobile
    ? findings.getByRole('list', { name: 'Kết quả theo từng dòng' })
    : findings.getByRole('table');
  await expect(rows).toBeVisible();
  if (mobile) {
    await expect(findings.getByRole('table')).toHaveCount(0);
    await expect(rows.getByRole('listitem')).toHaveCount(2);
  }
  await expect(rows.getByText('GHN111', { exact: true })).toBeVisible();
  await expect(rows.getByText('GHN999', { exact: true })).toBeVisible();
  await expect(rows.getByText('Đã giao', { exact: true })).toBeVisible();
  await expect(rows.getByText('DELIVERED', { exact: true })).toHaveCount(0);
  await expect(rows.getByText(/^-50\.000\s*[₫đ]$/)).toBeVisible();
  const reference = page.getByText('corr-cod-list', { exact: true });
  const disclosure = page.getByText('Chi tiết kỹ thuật', { exact: true });
  await expect(reference).toBeHidden();
  await disclosure.click();
  await expect(reference).toBeVisible();
  await disclosure.click();

  const filteredRequest = page.waitForRequest((request) => {
    const url = new URL(request.url());
    return (
      request.method() === 'GET' &&
      API_MATCH.test(url.pathname) &&
      url.searchParams.get('outcome') === 'COD_SHORT'
    );
  });
  const filter = page.getByLabel('Lọc theo kết quả');
  await filter.selectOption('COD_SHORT');
  await filteredRequest;
  await expect(rows.getByText('GHN111', { exact: true })).toBeVisible();
  await expect(rows.getByText('GHN999', { exact: true })).toHaveCount(0);
  await filter.focus();
  await page.keyboard.press('Tab');
  await expect(findings).toBeFocused();

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
}

test('runs initial body-free COD check after 409, filters outcome, and passes axe on desktop', async ({
  page,
}) => {
  await runAndFilter(page, false);
});

test('shows stacked findings at 390px with the same first-run, filter and keyboard flow', async ({
  page,
}) => {
  await runAndFilter(page, true);
});

test('blocked imports show a localized error and hide the support reference', async ({ page }) => {
  allow(page, 409);
  await serve(page, () => failure(409, 'IMPORT_NOT_STAGED'), { match: API_MATCH });

  const error = page.getByTestId('state-error');
  await expect(error.getByRole('alert')).toContainText(
    'Bảng kê này chưa ở trạng thái cho phép đối chiếu COD'
  );
  await expect(error.getByText(/\b(?:BLOCKED|STAGED)\b/)).toHaveCount(0);
  await expect(error.getByText('corr-409', { exact: true })).toBeHidden();
  await expect(error.getByRole('button', { name: 'Thử lại' })).toBeEnabled();
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  const forbidden = page.getByTestId('state-forbidden');
  await expect(
    forbidden.getByRole('heading', { name: 'Bạn chưa có quyền xem mục này' })
  ).toBeVisible();
  await expect(forbidden.getByRole('status')).toContainText(
    /Tài khoản không có đủ quyền hoặc có vận đơn trong bảng kê nằm ngoài phạm vi/
  );
  await expect(forbidden.getByRole('link', { name: 'Về bảng kê hãng vận chuyển' })).toHaveAttribute(
    'href',
    '/reconciliation/carrier-statements'
  );
  await expect(forbidden.getByRole('link', { name: 'Về trang tổng quan' })).toHaveAttribute(
    'href',
    '/dashboard'
  );
  await expect(forbidden.getByText('corr-403', { exact: true })).toBeHidden();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

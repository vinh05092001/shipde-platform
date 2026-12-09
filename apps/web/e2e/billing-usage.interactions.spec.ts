import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import {
  allow,
  failure,
  problems,
  registerLedgerHarness,
  SECRET,
  serve,
} from './cod-ledger-harness';

const CHARGE_ID = '33333333-3333-4333-8333-333333333333';
const WAIVER_ID = '88888888-8888-4888-8888-888888888888';

function emptyRenewal(url: URL) {
  if (url.pathname.endsWith('/plans')) return { json: { data: [] } };
  if (url.pathname.endsWith('/subscription'))
    return { json: { data: { current: null, pending: null, history: [] } } };
}

const options = { list: '/api/v1/billing/*', at: '/settings/billing' };

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import BillingUsagePage from './src/app/settings/billing/page';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><BillingUsagePage /></AppShell></AuthProvider>);
  };
`);

const PRICE_DEC = {
  id: '22222222-2222-4222-8222-222222222222',
  code: 'LIST-2026-12',
  unit_price_vnd: 1500,
  effective_from: '2026-11-30T17:00:00.000Z',
};

const CHARGE_LINE = {
  kind: 'CHARGE',
  id: CHARGE_ID,
  occurred_at: '2026-12-05T03:00:00.000Z',
  units: 1,
  reason_code: 'FIRST_CONCLUSIVE_AUDIT',
  waybill: 'GHN-BIL-001',
  carrier_account_id: '44444444-4444-4444-8444-444444444444',
  billable_event_id: CHARGE_ID,
  evidence: {
    statement_id: '55555555-5555-4555-8555-555555555555',
    statement_row_id: '66666666-6666-4666-8666-666666666666',
    line_number: 7,
    shipment_id: '77777777-7777-4777-8777-777777777777',
    billed_at: '2026-12-05T03:00:00.000Z',
  },
  price_version: PRICE_DEC,
  amount_vnd: 1500,
};

function makeStatementJson(period: string, lines: unknown[], totals: Record<string, unknown>) {
  return {
    data: {
      period,
      timezone: 'Asia/Ho_Chi_Minh',
      period_start: '2026-11-30T17:00:00.000Z',
      period_end: '2026-12-31T17:00:00.000Z',
      totals,
      lines,
    },
    meta: {
      correlation_id: 'corr-bil-01',
      page: 1,
      page_size: 50,
      total: lines.length,
    },
  };
}

test('renders priced usage statement, submits WAIVER with Idempotency-Key, refreshes and passes a11y', async ({
  page,
}) => {
  let waived = false;
  let capturedKey: string | null = null;
  let capturedBody: Record<string, unknown> | null = null;

  await serve(
    page,
    (url, route) => {
      const renewal = emptyRenewal(url);
      if (renewal) return renewal;
      const req = route.request();
      if (req.method() === 'GET' && url.pathname === '/api/v1/billing/usage-statement') {
        const period = url.searchParams.get('period') ?? '2026-12';
        if (!waived) {
          return {
            status: 200,
            json: makeStatementJson(period, [CHARGE_LINE], {
              charged_waybills: 1,
              waived: 0,
              reinstated: 0,
              net_units: 1,
              amount_vnd: 1500,
              unpriced_lines: 0,
            }),
          };
        }
        return {
          status: 200,
          json: makeStatementJson(
            period,
            [
              CHARGE_LINE,
              {
                ...CHARGE_LINE,
                kind: 'WAIVER',
                id: WAIVER_ID,
                units: -1,
                reason_code: 'AUDIT_REVERSED',
                amount_vnd: -1500,
              },
            ],
            {
              charged_waybills: 1,
              waived: 1,
              reinstated: 0,
              net_units: 0,
              amount_vnd: 0,
              unpriced_lines: 0,
            }
          ),
        };
      }
      if (req.method() === 'POST' && url.pathname === '/api/v1/billing/adjustments') {
        capturedKey = req.headers()['idempotency-key'] ?? null;
        capturedBody = req.postDataJSON() as Record<string, unknown>;
        waived = true;
        return {
          status: 201,
          json: {
            data: {
              id: WAIVER_ID,
              billable_event_id: CHARGE_ID,
              waybill: 'GHN-BIL-001',
              carrier_account_id: '44444444-4444-4444-8444-444444444444',
              kind: 'WAIVER',
              units: -1,
              reason_code: 'AUDIT_REVERSED',
              created_by: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
              created_at: '2026-12-06T03:00:00.000Z',
              charge_net_units: 0,
            },
            meta: { correlation_id: 'corr-bil-adj-01' },
          },
        };
      }
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    options
  );

  await expect(page.getByRole('heading', { name: 'Bảng kê sử dụng & phí đối soát' })).toBeVisible();
  await expect(page.getByText('GHN-BIL-001')).toBeVisible();
  await expect(page.getByTestId('billing-total-amount')).toHaveText('1.500 đ');
  await expect(page.getByText('LIST-2026-12')).toBeVisible();

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);

  await page.getByRole('button', { name: 'Điều chỉnh' }).click();
  await expect(page.getByRole('heading', { name: /Điều chỉnh khoản tính phí/ })).toBeVisible();
  await page.getByRole('button', { name: 'Xác nhận điều chỉnh' }).click();

  await expect(page.getByTestId('billing-feedback-success')).toContainText('GHN-BIL-001');
  await expect(page.getByTestId('billing-total-amount')).toHaveText('0 đ');
  expect(capturedKey).toBeTruthy();
  expect(capturedBody).toEqual({
    billable_event_id: CHARGE_ID,
    kind: 'WAIVER',
    reason_code: 'AUDIT_REVERSED',
  });
});

test('renews at 390px with keyboard selection, transfer instructions and a settled history entry', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const checkoutTime = Date.now();
  await page.clock.install({ time: checkoutTime });
  await page.clock.pauseAt(checkoutTime + 1000);
  const offer = {
    id: 'example',
    plan_name: 'Gói thử',
    term_months: 1,
    net_vnd: 100000,
    amount_vnd: 108000,
    vat_treatment: 'VAT8',
  };
  const intent = {
    id: 'test-intent',
    payment_code: 'SDABCDEFGH',
    status: 'PENDING',
    amount_vnd: 108000,
    expires_at: new Date(checkoutTime + 1800000).toISOString(),
    bank: { bin: '000000', account: '00000001', name: 'SHOP TEST', qr_url: 'unused' },
  };
  let paid = false;
  await serve(
    page,
    (url, route) => {
      const path = url.pathname;
      if (path.endsWith('/plans')) return { json: { data: [offer] } };
      if (path.endsWith('/subscription'))
        return {
          json: {
            data: {
              current: null,
              pending: null,
              history: paid ? [{ ...intent, paid_at: new Date().toISOString() }] : [],
            },
          },
        };
      if (path.endsWith('/payment-intents')) {
        expect(route.request().postDataJSON()).toEqual({ price_id: offer.id });
        return { status: 201, json: { data: intent } };
      }
      if (path.endsWith('/qr'))
        return {
          json: {
            data: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aEkAAAAASUVORK5CYII=',
          },
        };
      if (path.endsWith('/test-intent')) {
        paid = true;
        return { json: { data: { ...intent, status: 'PAID', bank: null } } };
      }
      if (path.endsWith('/usage-statement'))
        return {
          json: makeStatementJson('2026-12', [], {
            charged_waybills: 0,
            waivers: 0,
            reinstatements: 0,
            net_units: 0,
            amount_vnd: 0,
            unpriced_lines: 0,
          }),
        };
      throw new Error('Unexpected route ' + path);
    },
    { ...options, match: /\/api\/v1\/billing\// }
  );
  await page.getByLabel('Gói và kỳ hạn').focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('img', { name: /VietQR/ })).toBeVisible();
  await expect(page.getByText('SDABCDEFGH', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Sao chép nội dung' }).click();
  await expect(page.getByText(/Đã sao chép nội dung|Hãy chọn và sao chép/)).toBeVisible();
  const panel = page.getByRole('region', { name: 'Gói cước và gia hạn' });
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // A returning tab can wake after the deadline even though the bank settled in time.
  await page.clock.fastForward(1800000);
  await expect(page.getByText('Đã nhận thanh toán và gia hạn gói.')).toBeVisible({
    timeout: 12000,
  });
  await page.getByText(/Lịch sử thanh toán/).click();
  await expect(panel.locator('li')).toContainText('SDABCDEFGH');
});

test('shows explicit unpriced notice when unpriced_lines > 0 (D18)', async ({ page }) => {
  await serve(
    page,
    (url) => {
      const renewal = emptyRenewal(url);
      if (renewal) return renewal;
      const period = url.searchParams.get('period') ?? '2026-12';
      return {
        status: 200,
        json: makeStatementJson(
          period,
          [{ ...CHARGE_LINE, price_version: null, amount_vnd: null }],
          {
            charged_waybills: 1,
            waived: 0,
            reinstated: 0,
            net_units: 1,
            amount_vnd: null,
            unpriced_lines: 1,
          }
        ),
      };
    },
    options
  );

  await expect(page.getByTestId('billing-unpriced-notice')).toContainText('1 dòng');
  await expect(page.getByTestId('billing-total-amount')).toHaveText('Chưa áp giá đầy đủ');
});

test('surfaces 409 INVALID_STATE_TRANSITION safely without leaking raw server text', async ({
  page,
}) => {
  allow(page, 409);
  await serve(
    page,
    (url, route) => {
      const renewal = emptyRenewal(url);
      if (renewal) return renewal;
      if (route.request().method() === 'GET') {
        const period = url.searchParams.get('period') ?? '2026-12';
        return {
          status: 200,
          json: makeStatementJson(period, [CHARGE_LINE], {
            charged_waybills: 1,
            waived: 0,
            reinstated: 0,
            net_units: 1,
            amount_vnd: 1500,
            unpriced_lines: 0,
          }),
        };
      }
      return {
        status: 409,
        json: {
          error: {
            code: 'INVALID_STATE_TRANSITION',
            message: SECRET,
            retryable: false,
          },
          meta: { correlation_id: 'corr-bil-409' },
        },
      };
    },
    options
  );

  await page.getByRole('button', { name: 'Điều chỉnh' }).click();
  await page.getByRole('button', { name: 'Xác nhận điều chỉnh' }).click();

  const alert = page.getByTestId('billing-feedback-warn');
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('corr-bil-409');
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('shows ForbiddenPanel on 403 for scoped user', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), options);

  await expect(page.getByText(/phạm vi toàn cửa hàng/)).toBeVisible();
  await expect(page.getByText('corr-403')).toBeVisible();
});

test('ends session cleanly on 401', async ({ page }) => {
  allow(page, 401);
  // Signing out cancels the other in-flight statement and renewal reads.
  problems.get(page)!.aborts = true;
  await serve(page, () => failure(401, 'SESSION_INVALID'), options);

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText('corr-401')).toBeVisible();
});

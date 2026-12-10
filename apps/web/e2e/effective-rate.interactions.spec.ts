import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import Page from './src/app/reconciliation/rates/effective/page';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/rates/effective');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(AppShell, { defaultOpen: true }, React.createElement(Page))
    )
  );
};`;

registerLedgerHarness(APP);

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const VERSION_ID = '22222222-2222-4222-8222-222222222222';
const API_MATCH = /\/api\/v1\/rates\/versions\/effective/;

test('resolves COVERED version by date, resolves UNCOVERED gap by Vietnam instant, and passes axe', async ({
  page,
}) => {
  await serve(
    page,
    (url) => {
      if (url.searchParams.has('date')) {
        return {
          status: 200,
          json: {
            data: {
              carrier_account_id: ACCOUNT_ID,
              service_code: 'STANDARD',
              date: '2026-12-06',
              basis: 'DATE',
              coverage: 'COVERED',
              version: {
                id: VERSION_ID,
                version: 3,
                effective_from: '2026-07-01',
                effective_to: null,
              },
            },
            meta: { correlation_id: 'corr-rate-1' },
          },
        };
      }
      expect(url.searchParams.get('at')).toBe('2026-12-05T17:00:00Z');
      return {
        status: 200,
        json: {
          data: {
            carrier_account_id: ACCOUNT_ID,
            service_code: 'STANDARD',
            date: '2026-12-06',
            basis: 'INSTANT_VN',
            coverage: 'UNCOVERED',
            version: null,
          },
          meta: { correlation_id: 'corr-rate-2' },
        },
      };
    },
    { match: API_MATCH }
  );

  await page.getByLabel('Tài khoản hãng', { exact: true }).selectOption(ACCOUNT_ID);
  await page.getByRole('button', { name: 'Kiểm tra bảng giá hiệu lực' }).click();

  await expect(page.getByText('Có bảng giá hiệu lực', { exact: true })).toBeVisible();
  await expect(page.getByText(/\bCOVERED\b/)).toHaveCount(0);
  await expect(page.getByText(VERSION_ID, { exact: true })).toBeHidden();
  const details = page.getByText('Chi tiết kỹ thuật', { exact: true });
  await details.click();
  await expect(page.getByText(VERSION_ID, { exact: true })).toBeVisible();
  await details.click();
  await expect(page.getByText('v3')).toBeVisible();
  await expect(page.getByText('2026-07-01')).toBeVisible();

  await page.getByRole('radio', { name: 'Thời điểm theo giờ Việt Nam', exact: true }).check();
  await page.getByRole('button', { name: 'Kiểm tra bảng giá hiệu lực' }).click();
  await expect(page.getByText('Chưa có bảng giá hiệu lực', { exact: true })).toBeVisible();
  await expect(
    page.getByText(/Kiểm toán cước chỉ mang tính tham khảo hoặc báo thiếu dữ liệu/)
  ).toBeVisible();
  await expect(page.getByText(/\bUNCOVERED\b|BR-RATE-02/)).toHaveCount(0);

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
});

test('an empty account marks and focuses the field, and editing clears the mark', async ({
  page,
}) => {
  allow(page, 404);
  let calls = 0;
  await serve(
    page,
    () => {
      calls += 1;
      return failure(404, 'NOT_FOUND');
    },
    { match: API_MATCH }
  );
  await page.getByRole('button', { name: 'Kiểm tra bảng giá hiệu lực' }).click();

  const account = page.getByLabel('Tài khoản hãng', { exact: true });
  await expect(page.getByRole('alert')).toContainText(
    'Mã tài khoản hãng vận chuyển không đúng định dạng.'
  );
  await expect(account).toHaveAttribute('aria-invalid', 'true');
  await expect(account).toHaveAttribute('aria-describedby', 'eff-rate-form-error');
  await expect(account).toBeFocused();

  expect(calls).toBe(0);

  await account.selectOption(ACCOUNT_ID);
  await expect(account).not.toHaveAttribute('aria-invalid', 'true');
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await page.getByLabel('Tài khoản hãng', { exact: true }).selectOption(ACCOUNT_ID);
  await page.getByRole('button', { name: 'Kiểm tra bảng giá hiệu lực' }).click();

  await expect(
    page.getByText('Vai trò của bạn chưa được cấp quyền xem bảng giá hợp đồng.')
  ).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await page.getByLabel('Tài khoản hãng', { exact: true }).selectOption(ACCOUNT_ID);
  await page.getByRole('button', { name: 'Kiểm tra bảng giá hiệu lực' }).click();

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

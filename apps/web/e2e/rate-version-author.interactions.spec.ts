import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const VERSION_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const API_MATCH = /\/api\/v1\/rates\/versions/;

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { RateVersionAuthorPanel } from './src/features/rate-version-author/RateVersionAuthorPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState(null, '', '/reconciliation/rates/versions/new');
  createRoot(document.getElementById('root')).render(
    <AuthProvider><AppShell defaultOpen><RateVersionAuthorPanel /></AppShell></AuthProvider>
  );
};`;

registerLedgerHarness(APP);

test('authors a DRAFT structured rate version with brackets and extra step, shows full zone read-back, and passes axe', async ({
  page,
}) => {
  const capturedBodies: Record<string, unknown>[] = [];

  await serve(
    page,
    (_url, route) => {
      const req = route.request();
      if (req.method() === 'POST') {
        capturedBodies.push(JSON.parse(req.postData() ?? '{}') as Record<string, unknown>);
        return {
          status: 201,
          json: {
            data: {
              id: VERSION_ID,
              carrier_account_id: ACCOUNT_ID,
              service_code: 'STANDARD',
              version: 1,
              status: 'DRAFT',
              effective_from: '2026-12-06',
              effective_to: null,
              source_reference: 'Phụ lục 01 HĐ GHN-2026',
              volumetric_divisor: 5000,
              weight_rounding_step_g: 500,
              vat_rate_bps: 800,
              prices_include_vat: false,
              vat_rounding: 'HALF_UP',
              zones: [
                {
                  zone: 'INTRA_PROVINCE',
                  brackets: [
                    { up_to_g: 500, fee_vnd: 15000 },
                    { up_to_g: 1000, fee_vnd: 18000 },
                  ],
                  extra_step: { step_g: 500, fee_vnd: 2500 },
                },
              ],
              created_by: USER_ID,
              created_at: '2026-12-06T02:00:00.000Z',
              submitted_by: null,
              submitted_at: null,
              reviewed_by: null,
              reviewed_at: null,
              review_note: null,
            },
            meta: { correlation_id: 'corr-rate-201' },
          },
        };
      }
      return { status: 404, json: { error: { code: 'NOT_FOUND', message: 'nope' } } };
    },
    { match: API_MATCH }
  );

  await page.getByLabel('Tài khoản hãng', { exact: true }).selectOption(ACCOUNT_ID);
  await page.getByLabel('Nguồn hợp đồng / phụ lục (bắt buộc)').fill('Phụ lục 01 HĐ GHN-2026');
  await page.getByTestId('rate-submit-draft').click();

  await expect(page.getByTestId('rate-version-read-result')).toBeVisible();
  await expect(page.getByTestId('rate-zone-summary-INTRA_PROVINCE')).toContainText('15.000');
  await expect(page.getByTestId('rate-zone-summary-INTRA_PROVINCE')).toContainText('2.500');
  expect(capturedBodies[0]?.service_code).toBe('STANDARD');
  expect(capturedBodies[0]?.vat_rate_bps).toBe(800);

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows safe 403 panel on forbidden create without raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await page.getByLabel('Tài khoản hãng', { exact: true }).selectOption(ACCOUNT_ID);
  await page.getByLabel('Nguồn hợp đồng / phụ lục (bắt buộc)').fill('Phụ lục 01');
  await page.getByTestId('rate-submit-draft').click();

  await expect(page.getByText(/reconciliation:author_rate_policy/i)).toBeVisible();
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('handles 401 session expiry cleanly', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await page.getByLabel('Tài khoản hãng', { exact: true }).selectOption(ACCOUNT_ID);
  await page.getByLabel('Nguồn hợp đồng / phụ lục (bắt buộc)').fill('Phụ lục 01');
  await page.getByTestId('rate-submit-draft').click();

  await expect(page.getByTestId('signed-out')).toBeVisible();
});

test('a rejected draft or lookup marks and focuses the field and sends nothing', async ({
  page,
}) => {
  const seen = await serve(page, () => failure(500, 'UNEXPECTED'), { match: API_MATCH });

  await page.getByTestId('rate-submit-draft').click();
  await expect(page.getByTestId('rate-validation-errors')).toBeVisible();
  const account = page.getByLabel('Tài khoản hãng', { exact: true });
  await expect(account).toHaveAttribute('aria-invalid', 'true');
  await expect(account).toHaveAttribute('aria-describedby', 'rate-validation-errors');
  await expect(account).toBeFocused();
  await account.selectOption(ACCOUNT_ID);
  await expect(account).not.toHaveAttribute('aria-invalid', 'true');

  await page.getByTestId('rate-lookup-submit').click();
  const lookup = page.getByLabel('Xem nhanh bảng nấc cước của phiên bản đã tạo (UUID)');
  await expect(lookup).toHaveAttribute('aria-invalid', 'true');
  await expect(lookup).toHaveAttribute('aria-describedby', 'rate-author-error');
  await expect(lookup).toBeFocused();
  expect(seen).toHaveLength(0);
});

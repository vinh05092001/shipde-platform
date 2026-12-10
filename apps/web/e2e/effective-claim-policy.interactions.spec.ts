import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import Page from './src/app/reconciliation/rates/claims/effective/page';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/rates/claims/effective');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(AppShell, { defaultOpen: true }, React.createElement(Page))
    )
  );
};`;

registerLedgerHarness(APP);

const POLICY_ID = '11111111-1111-4111-8111-111111111111';
const AUTHOR_ID = '22222222-2222-4222-8222-222222222222';
const REVIEWER_ID = '33333333-3333-4333-8333-333333333333';
const API_MATCH = /\/api\/v1\/policies\/claims\/effective/;

test('resolves APPROVED claim policy for default today and explicit date, and passes axe', async ({
  page,
}) => {
  const seenUrls: string[] = [];
  await serve(
    page,
    (url) => {
      seenUrls.push(url.toString());
      const effectiveOn = url.searchParams.get('on') || '2026-12-06';
      return {
        status: 200,
        json: {
          data: {
            id: POLICY_ID,
            carrier_code: url.searchParams.get('carrier_code') || 'GHN',
            claim_category: url.searchParams.get('claim_category') || 'LOST',
            version: 2,
            status: 'APPROVED',
            trigger_event: 'DELIVERED',
            deadline_days: 7,
            evidence_requirements: ['PACKING_PHOTO', 'INVOICE'],
            source_reference: 'Phụ lục hợp đồng GHN 2026 điều 4.2',
            effective_from: '2026-01-01',
            effective_to: null,
            created_by: AUTHOR_ID,
            created_at: '2026-01-01T01:00:00Z',
            submitted_by: AUTHOR_ID,
            submitted_at: '2026-01-01T02:00:00Z',
            reviewed_by: REVIEWER_ID,
            reviewed_at: '2026-01-01T03:00:00Z',
            review_note: null,
          },
          meta: { correlation_id: 'corr-clp-eff-1', effective_on: effectiveOn },
        },
      };
    },
    { match: API_MATCH }
  );

  await page.getByRole('button', { name: 'Kiểm tra chính sách hiệu lực' }).click();

  await expect(page.getByTestId('effective-claim-policy-result')).toBeVisible();
  await expect(page.getByText('GHN — Thất lạc (v2)')).toBeVisible();
  await expect(page.getByText('7 ngày lịch sau mốc giao thành công')).toBeVisible();
  await expect(page.getByText('Đã duyệt', { exact: true })).toBeVisible();
  await expect(
    page.getByTestId('effective-claim-policy-result').locator('details:not([open])')
  ).not.toHaveCount(0);
  await expect(page.getByText('Ảnh đóng gói')).toBeVisible();
  await expect(page.getByText('Hoá đơn')).toBeVisible();
  expect(seenUrls[0]).not.toContain('on=');

  await page.getByLabel('Hãng vận chuyển').selectOption('VIETTEL_POST');
  await page.getByLabel('Loại khiếu nại').selectOption('COD');
  await page.getByLabel('Ngày hiệu lực (tuỳ chọn, YYYY-MM-DD)').fill('2026-06-15');
  await page.getByRole('button', { name: 'Kiểm tra chính sách hiệu lực' }).click();

  await expect(page.getByText('Viettel Post — Sai COD (v2)')).toBeVisible();
  await expect(page.getByText('15/06/2026')).toBeVisible();
  expect(seenUrls[1]).toContain('carrier_code=VIETTEL_POST');
  expect(seenUrls[1]).toContain('claim_category=COD');
  expect(seenUrls[1]).toContain('on=2026-06-15');

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
});

test('shows clean RULE_NOT_APPROVED (422) and CONFLICT (409) states without leaking raw server text', async ({
  page,
}) => {
  allow(page, 422);
  allow(page, 409);
  let call = 0;
  await serve(
    page,
    () => {
      call += 1;
      if (call === 1) return failure(422, 'RULE_NOT_APPROVED');
      return failure(409, 'CONFLICT');
    },
    { match: API_MATCH }
  );

  await page.getByRole('button', { name: 'Kiểm tra chính sách hiệu lực' }).click();
  await expect(page.getByTestId('state-rule-not-approved')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);

  await page.getByRole('button', { name: 'Kiểm tra chính sách hiệu lực' }).click();
  await expect(page.getByTestId('state-policy-conflict')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('validates impossible calendar day client-side, handles 403 and 401 safely', async ({
  page,
}) => {
  allow(page, 403);
  allow(page, 401);
  let call = 0;
  await serve(
    page,
    () => {
      call += 1;
      if (call === 1) return failure(403, 'FORBIDDEN');
      return failure(401, 'SESSION_INVALID');
    },
    { match: API_MATCH }
  );

  await page.getByLabel('Ngày hiệu lực (tuỳ chọn, YYYY-MM-DD)').fill('2026-02-30');
  await page.getByRole('button', { name: 'Kiểm tra chính sách hiệu lực' }).click();
  await expect(page.getByRole('alert')).toContainText('YYYY-MM-DD');
  const onDate = page.getByLabel('Ngày hiệu lực (tuỳ chọn, YYYY-MM-DD)');
  await expect(onDate).toHaveAttribute('aria-invalid', 'true');
  await expect(onDate).toHaveAttribute('aria-describedby', 'eff-claim-form-error');
  await expect(onDate).toBeFocused();
  expect(call).toBe(0);

  await page.getByLabel('Ngày hiệu lực (tuỳ chọn, YYYY-MM-DD)').fill('');
  await page.getByRole('button', { name: 'Kiểm tra chính sách hiệu lực' }).click();
  await expect(
    page.getByText('Vai trò của bạn chưa được cấp quyền xem biểu giá và chính sách hợp đồng.')
  ).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);

  await page.getByLabel('Ngày hiệu lực (tuỳ chọn, YYYY-MM-DD)').fill('2026-12-06');
  await page.getByRole('button', { name: 'Kiểm tra chính sách hiệu lực' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

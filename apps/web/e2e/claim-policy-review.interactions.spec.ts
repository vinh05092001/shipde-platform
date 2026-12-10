import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const POLICY_ID = '11111111-1111-4111-8111-111111111111';
const AUTHOR_ID = '22222222-2222-4222-8222-222222222222';
const REVIEWER_ID = '33333333-3333-4333-8333-333333333333';

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { ClaimPolicyReviewPanel } from './src/features/claim-policy-review/ClaimPolicyReviewPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/rates/claims/${POLICY_ID}/review');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        AppShell,
        { defaultOpen: true },
        React.createElement(ClaimPolicyReviewPanel, { policyId: '${POLICY_ID}' })
      )
    )
  );
};`;

registerLedgerHarness(APP);

const API_MATCH = /\/api\/v1\/policies\/claims\//;

const makePolicy = (over: Record<string, unknown> = {}) => ({
  id: POLICY_ID,
  carrier_code: 'GHN',
  claim_category: 'LOST',
  version: 2,
  status: 'DRAFT',
  trigger_event: 'DELIVERED',
  deadline_days: 7,
  evidence_requirements: ['PACKING_PHOTO', 'INVOICE'],
  source_reference: 'Phụ lục GHN 2026 điều 4.2',
  effective_from: '2026-01-01',
  effective_to: null,
  created_by: AUTHOR_ID,
  created_at: '2026-01-01T01:00:00Z',
  submitted_by: null,
  submitted_at: null,
  reviewed_by: null,
  reviewed_at: null,
  review_note: null,
  ...over,
});

test('submits DRAFT then approves PENDING_REVIEW, and passes axe', async ({ page }) => {
  await serve(
    page,
    (url) => {
      if (url.pathname.endsWith('/submit')) {
        return {
          status: 200,
          json: {
            data: makePolicy({
              status: 'PENDING_REVIEW',
              submitted_by: AUTHOR_ID,
              submitted_at: '2026-01-02T01:00:00Z',
            }),
            meta: { correlation_id: 'corr-submit-1' },
          },
        };
      }
      if (url.pathname.endsWith('/approve')) {
        return {
          status: 200,
          json: {
            data: makePolicy({
              status: 'APPROVED',
              submitted_by: AUTHOR_ID,
              submitted_at: '2026-01-02T01:00:00Z',
              reviewed_by: REVIEWER_ID,
              reviewed_at: '2026-01-03T01:00:00Z',
            }),
            meta: { correlation_id: 'corr-approve-1' },
          },
        };
      }
      return {
        status: 200,
        json: { data: makePolicy(), meta: { correlation_id: 'corr-get-1' } },
      };
    },
    { match: API_MATCH }
  );

  await expect(page.getByTestId('claim-policy-submit-panel')).toBeVisible();
  const detail = page.getByTestId('claim-policy-review-detail');
  await expect(detail.getByText(AUTHOR_ID, { exact: true })).toBeHidden();
  await detail.getByText('Chi tiết kỹ thuật người tạo', { exact: true }).click();
  await expect(detail.getByText(AUTHOR_ID, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Gửi duyệt phiên bản' }).click();
  await expect(page.getByTestId('claim-policy-action-done')).toContainText('Đã gửi duyệt');
  await expect(page.getByTestId('claim-policy-decision-panel')).toBeVisible();

  await page.getByRole('button', { name: 'Phê duyệt phiên bản' }).click();
  await expect(page.getByTestId('claim-policy-action-done')).toContainText('Đã phê duyệt');
  await expect(page.getByTestId('claim-policy-terminal-note')).toBeVisible();

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
});

test('handles self-review 403, overlap 409, client reject validation, and reject 200 without leaking server text', async ({
  page,
}) => {
  allow(page, 403);
  allow(page, 409);
  let approveCalls = 0;
  await serve(
    page,
    (url) => {
      if (url.pathname.endsWith('/approve')) {
        approveCalls += 1;
        if (approveCalls === 1) return failure(403, 'SELF_REVIEW_FORBIDDEN');
        return failure(409, 'EFFECTIVE_RANGE_OVERLAP');
      }
      if (url.pathname.endsWith('/reject')) {
        return {
          status: 200,
          json: {
            data: makePolicy({
              status: 'REJECTED',
              submitted_by: AUTHOR_ID,
              submitted_at: '2026-01-02T01:00:00Z',
              reviewed_by: REVIEWER_ID,
              reviewed_at: '2026-01-03T02:00:00Z',
              review_note: 'Thiếu số điều khoản hợp đồng.',
            }),
            meta: { correlation_id: 'corr-reject-1' },
          },
        };
      }
      return {
        status: 200,
        json: {
          data: makePolicy({
            status: 'PENDING_REVIEW',
            submitted_by: AUTHOR_ID,
            submitted_at: '2026-01-02T01:00:00Z',
          }),
          meta: { correlation_id: 'corr-get-2' },
        },
      };
    },
    { match: API_MATCH }
  );

  await expect(page.getByTestId('claim-policy-decision-panel')).toBeVisible();
  await page.getByRole('button', { name: 'Phê duyệt phiên bản' }).click();
  await expect(page.getByTestId('claim-policy-action-error-self-review')).toContainText(
    'tách bạch'
  );
  await expect(page.getByText(SECRET)).toHaveCount(0);

  await page.getByRole('button', { name: 'Phê duyệt phiên bản' }).click();
  await expect(page.getByTestId('claim-policy-action-error-overlap')).toContainText('chồng lấn');
  await expect(page.getByText(SECRET)).toHaveCount(0);

  await page.getByRole('button', { name: 'Từ chối phiên bản' }).click();
  await expect(page.getByText('Lý do từ chối bắt buộc')).toBeVisible();

  await page.getByLabel(/Lý do từ chối/).fill('Thiếu số điều khoản hợp đồng.');
  await page.getByRole('button', { name: 'Từ chối phiên bản' }).click();
  await expect(page.getByTestId('claim-policy-action-done')).toContainText('Đã từ chối');
  await expect(page.getByTestId('claim-policy-review-note')).toContainText(
    'Thiếu số điều khoản hợp đồng.'
  );
});

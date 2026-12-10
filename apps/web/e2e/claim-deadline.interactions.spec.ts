import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import {
  CLAIM_DEADLINE_PATH,
  claimDeadlineRecordPath,
} from '../src/features/claim-deadlines/claim-deadline-api';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

const CLAIM_ID = '22222222-2222-4222-8222-222222222222';
const POLICY_ID = '11111111-1111-4111-8111-111111111111';

const options = {
  list: '/api/v1/claims/*',
  at: '/claims/deadline',
};

registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import ClaimDeadlinePage from './src/app/claims/deadline/page';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><ClaimDeadlinePage /></AppShell></AuthProvider>);
  };
`);

const SAMPLE_DEADLINE = {
  carrier_code: 'GHN',
  claim_category: 'LOST',
  trigger_event: 'DELIVERED',
  trigger_occurred_at: '2026-12-01T03:00:00.000Z',
  time_zone: 'Asia/Ho_Chi_Minh',
  trigger_local_date: '2026-12-01',
  deadline_days: 30,
  deadline_local_date: '2026-12-31',
  deadline_at: '2026-12-31T16:59:59.999Z',
  evidence_requirements: ['PACKING_PHOTO', 'INVOICE'],
  policy: {
    id: POLICY_ID,
    version: 3,
    effective_from: '2026-01-01',
    effective_to: null,
  },
};

test('calculates deadline from approved policy, records on DRAFT claim without body, and passes a11y', async ({
  page,
}) => {
  let capturedQuery: string | null = null;
  let capturedRecordBody: string | null = 'UNSET';

  await serve(
    page,
    (url, route) => {
      const req = route.request();
      if (req.method() === 'GET' && url.pathname === CLAIM_DEADLINE_PATH) {
        capturedQuery = url.search;
        return {
          status: 200,
          json: {
            data: SAMPLE_DEADLINE,
            meta: { correlation_id: 'corr-clm-calc-01' },
          },
        };
      }
      if (req.method() === 'POST' && url.pathname === claimDeadlineRecordPath(CLAIM_ID)) {
        capturedRecordBody = req.postData();
        return {
          status: 200,
          json: {
            data: {
              claim_id: CLAIM_ID,
              deadline: SAMPLE_DEADLINE,
              trigger_source: 'SHIPMENT_EVENT',
              expired: true,
              evaluated_at: '2027-01-02T03:00:00.000Z',
            },
            meta: { correlation_id: 'corr-clm-rec-01', changed: true },
          },
        };
      }
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    options
  );

  await expect(
    page.getByRole('heading', { name: 'Tính hạn nộp khiếu nại & chứng từ bắt buộc' })
  ).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByRole('button', { name: 'Tính hạn khiếu nại' }).click();
  await expect(page.getByTestId('claim-deadline-local-date')).toHaveText('2026-12-31');
  await expect(page.getByText('Phiên bản v3')).toBeVisible();
  await expect(page.getByText('Ảnh đóng gói hàng hóa')).toBeVisible();
  await expect(page.getByTestId('claim-deadline-result')).not.toContainText(/DELIVERED|APPROVED/);
  await expect(page.getByText('corr-clm-calc-01')).toBeHidden();
  expect(capturedQuery).toContain('carrier_code=GHN');
  expect(capturedQuery).toContain('trigger_occurred_at=2026-12-01T10%3A00%3A00%2B07%3A00');

  await page.getByLabel('Mã hồ sơ khiếu nại', { exact: true }).fill(CLAIM_ID);
  await page.getByRole('button', { name: 'Tính & lưu vào hồ sơ' }).click();
  await expect(page.getByTestId('claim-deadline-expiry-badge')).toHaveText(
    'Đã quá hạn nộp khiếu nại'
  );
  expect(capturedRecordBody).toBeNull();
});

test('shows safe warning with policy link on 422 RULE_NOT_APPROVED without leaking raw text', async ({
  page,
}) => {
  allow(page, 422);
  await serve(
    page,
    () => ({
      status: 422,
      json: {
        error: { code: 'RULE_NOT_APPROVED', message: SECRET, retryable: false },
        meta: { correlation_id: 'corr-clm-422' },
      },
    }),
    options
  );

  await page.getByRole('button', { name: 'Tính hạn khiếu nại' }).click();
  const warn = page.getByTestId('claim-deadline-feedback-warn');
  await expect(warn).toContainText('Chưa có chính sách khiếu nại đã phê duyệt');
  await expect(warn).not.toContainText('APPROVED');
  await expect(warn.getByText('corr-clm-422')).toBeHidden();
  await warn.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(warn.getByText('corr-clm-422')).toBeVisible();
  await expect(warn.getByRole('link', { name: 'Mở chính sách khiếu nại' })).toHaveAttribute(
    'href',
    '/reconciliation/rates/claims'
  );
  await expect(page.locator('body')).not.toContainText(SECRET);
});

test('shows forbidden banner on 403 and ends session on 401', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), options);
  await page.getByRole('button', { name: 'Tính hạn khiếu nại' }).click();
  const warn = page.getByTestId('claim-deadline-feedback-warn');
  await expect(warn.getByText('corr-403')).toBeHidden();
  await warn.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(warn.getByText('corr-403')).toBeVisible();
});

test('401 on calculate ends session cleanly', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), options);
  await page.getByRole('button', { name: 'Tính hạn khiếu nại' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  const signedOut = page.getByTestId('signed-out');
  await expect(signedOut.getByText('corr-401')).toBeHidden();
  await signedOut.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(signedOut.getByText('corr-401')).toBeVisible();
});

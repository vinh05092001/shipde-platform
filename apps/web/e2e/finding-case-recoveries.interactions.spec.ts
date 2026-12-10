import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const CASE_ID = '11111111-1111-4111-8111-111111111111';
const FINDING_ID = '22222222-2222-4222-8222-222222222222';
const SHIPMENT_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = '44444444-4444-4444-8444-444444444444';
const LINE_ID = '55555555-5555-4555-8555-555555555555';
const REC_ID = '66666666-6666-4666-8666-666666666666';
const API_MATCH = new RegExp(`/api/v1/findings/${FINDING_ID}/case/recoveries$`);

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { FindingCaseRecoveriesPanel } from './src/features/finding-case-recoveries/FindingCaseRecoveriesPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState(null, '', '/reconciliation/findings/${FINDING_ID}/recoveries');
  createRoot(document.getElementById('root')).render(
    <AuthProvider><AppShell defaultOpen><FindingCaseRecoveriesPanel findingId="${FINDING_ID}" /></AppShell></AuthProvider>
  );
};`;

registerLedgerHarness(APP);

test('loads ACCEPTED_UNPAID case, records bank-proven recovery installment into RECOVERED_FULL, and passes axe', async ({
  page,
}) => {
  let recorded = false;

  await serve(
    page,
    (_url, route) => {
      const req = route.request();
      if (req.method() === 'POST') {
        expect(req.postDataJSON()).toEqual({ bank_line_id: LINE_ID, amount_vnd: 300000 });
        recorded = true;
      }
      return {
        status: req.method() === 'POST' ? 201 : 200,
        json: {
          data: {
            case: {
              id: CASE_ID,
              finding_id: FINDING_ID,
              status: recorded ? 'RECOVERED_FULL' : 'ACCEPTED_UNPAID',
              suspected_vnd: 300000,
              verified_vnd: 300000,
              accepted_vnd: 300000,
              received_vnd: recorded ? 300000 : null,
              opened_by: USER_ID,
              opened_at: '2026-12-04T01:00:00.000Z',
              finding: {
                type: 'D5_COD_MISMATCH',
                status: 'CONFIRMED',
                tracking_code: 'GHN123456',
                shipment_id: SHIPMENT_ID,
              },
            },
            recoveries: recorded
              ? [
                  {
                    id: REC_ID,
                    bank_line_id: LINE_ID,
                    amount_vnd: 300000,
                    received_at: '2026-12-05T08:00:00.000Z',
                    recorded_by: USER_ID,
                    recorded_at: '2026-12-06T02:00:00.000Z',
                  },
                ]
              : [],
          },
          meta: { correlation_id: recorded ? 'corr-cas03-post' : 'corr-cas03-get' },
        },
      };
    },
    { match: API_MATCH }
  );

  await expect(page.getByText('Chưa có đợt thu hồi nào được ghi nhận.')).toBeVisible();
  await page.getByLabel('Mã dòng sao kê ngân hàng', { exact: true }).fill(LINE_ID);
  await page.getByLabel('Số tiền thu hồi (VND nguyên dương)').fill('300000');
  await page.getByRole('button', { name: 'Ghi nhận đợt thu hồi' }).click();

  const status = page.getByRole('status');
  await expect(status).toContainText('Trạng thái hồ sơ: Đã thu hồi toàn bộ');
  await expect(status).not.toContainText('RECOVERED_FULL');
  await expect(page.getByText(LINE_ID)).toBeVisible();

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await expect(
    page.getByText('Tài khoản chưa được cấp quyền xem hoặc đối soát hồ sơ chênh lệch.', {
      exact: true,
    })
  ).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/reconciliation:run_review_audit/i);
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

function recoverySnapshot(
  options: { findingId?: string; caseId?: string; amountVnd?: number } = {}
) {
  const { findingId = FINDING_ID, caseId = CASE_ID, amountVnd } = options;
  return {
    data: {
      case: {
        id: caseId,
        finding_id: findingId,
        status: amountVnd ? 'PARTIALLY_RECOVERED' : 'ACCEPTED_UNPAID',
        suspected_vnd: 300000,
        verified_vnd: 300000,
        accepted_vnd: 300000,
        received_vnd: amountVnd ?? null,
        opened_by: USER_ID,
        opened_at: '2026-12-04T01:00:00.000Z',
        finding: {
          type: 'D5_COD_MISMATCH',
          status: 'CONFIRMED',
          tracking_code: 'GHN123456',
          shipment_id: SHIPMENT_ID,
        },
      },
      recoveries: amountVnd
        ? [
            {
              id: REC_ID,
              bank_line_id: LINE_ID,
              amount_vnd: amountVnd,
              received_at: '2026-12-05T08:00:00.000Z',
              recorded_by: USER_ID,
              recorded_at: '2026-12-06T02:00:00.000Z',
            },
          ]
        : [],
    },
    meta: { correlation_id: 'corr-cas03-scope' },
  };
}

test('does not render a valid snapshot for a different finding', async ({ page }) => {
  await serve(
    page,
    () => ({
      status: 200,
      json: recoverySnapshot({ findingId: SHIPMENT_ID }),
    }),
    { match: API_MATCH }
  );

  await expect(page.getByRole('alert')).toContainText('Không thể tải các đợt thu hồi');
  await expect(page.getByText('GHN123456')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Ghi nhận đợt thu hồi' })).toHaveCount(0);
});

test('a POST snapshot without the exact amount must be settled by scoped GET', async ({ page }) => {
  const methods: string[] = [];
  await serve(
    page,
    (_url, route) => {
      const req = route.request();
      methods.push(req.method());
      if (req.method() === 'POST') {
        expect(req.postDataJSON()).toEqual({ bank_line_id: LINE_ID, amount_vnd: 150000 });
        return { status: 201, json: recoverySnapshot({ amountVnd: 140000 }) };
      }
      return {
        status: 200,
        json: recoverySnapshot({ amountVnd: methods.length > 1 ? 150000 : undefined }),
      };
    },
    { match: API_MATCH }
  );

  await page.getByLabel('Mã dòng sao kê ngân hàng', { exact: true }).fill(LINE_ID);
  await page.getByLabel('Số tiền thu hồi (VND nguyên dương)').fill('150000');
  await page.getByRole('button', { name: 'Ghi nhận đợt thu hồi' }).click();

  await expect(page.getByRole('status')).toContainText('Đã kiểm tra và thấy đợt thu hồi');
  expect(methods).toEqual(['GET', 'POST', 'GET']);
  await expect(page.getByRole('row').filter({ hasText: LINE_ID })).toContainText(/150.000/);
});

test('keeps retry locked until rechecking the original case has succeeded', async ({ page }) => {
  const methods: string[] = [];
  await serve(
    page,
    (_url, route) => {
      const req = route.request();
      methods.push(req.method());
      if (req.method() === 'POST') {
        expect(req.postDataJSON()).toEqual({ bank_line_id: LINE_ID, amount_vnd: 150000 });
        if (methods.length === 2) return { status: 201, json: recoverySnapshot() };
        return { status: 201, json: recoverySnapshot({ amountVnd: 150000 }) };
      }
      return {
        status: 200,
        json: recoverySnapshot({ caseId: methods.length === 3 ? REC_ID : undefined }),
      };
    },
    { match: API_MATCH }
  );

  const amount = page.getByLabel('Số tiền thu hồi (VND nguyên dương)');
  const submit = page.getByRole('button', { name: 'Ghi nhận đợt thu hồi' });
  await page.getByLabel('Mã dòng sao kê ngân hàng', { exact: true }).fill(LINE_ID);
  await amount.fill('150000');
  await submit.click();

  await expect(page.getByRole('alert')).toContainText('Chưa xác minh được');
  await expect(submit).toBeDisabled();
  await expect(amount).toHaveValue('150000');
  await expect(amount).toBeDisabled();
  expect(methods).toEqual(['GET', 'POST', 'GET']);

  await page.getByRole('button', { name: 'Kiểm tra lại đợt thu hồi' }).click();
  await expect(page.getByRole('alert')).toContainText('Chưa thấy đợt thu hồi này');
  await expect(amount).toHaveValue('150000');
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page.getByRole('status')).toContainText('Đã ghi nhận đợt thu hồi');
  expect(methods).toEqual(['GET', 'POST', 'GET', 'GET', 'POST']);
});

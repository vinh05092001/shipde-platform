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
  await page.getByLabel('Mã dòng sao kê ngân hàng (bank_line_id UUID)').fill(LINE_ID);
  await page.getByLabel('Số tiền thu hồi (VND nguyên dương)').fill('300000');
  await page.getByRole('button', { name: 'Ghi nhận đợt thu hồi' }).click();

  await expect(page.getByRole('status')).toContainText('Trạng thái hồ sơ: RECOVERED_FULL');
  await expect(page.getByText(LINE_ID)).toBeVisible();

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await expect(page.getByText(/reconciliation:run_review_audit/i)).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

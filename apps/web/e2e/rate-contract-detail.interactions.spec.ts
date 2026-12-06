import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const DOC_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const UPLOADER_ID = '33333333-3333-4333-8333-333333333333';
const CHECKSUM = 'b'.repeat(64);

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { RateContractDocumentDetailPanel } from './src/features/rate-contracts/RateContractDocumentDetailPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/rates/documents/${DOC_ID}');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        AppShell,
        { defaultOpen: true },
        React.createElement(RateContractDocumentDetailPanel, { documentId: '${DOC_ID}' })
      )
    )
  );
};`;

registerLedgerHarness(APP);

const API_MATCH = /\/api\/v1\/rate-contract-documents\//;

test('renders contract document detail, SHA-256 checksum, scan status, and passes axe', async ({
  page,
}) => {
  await serve(
    page,
    () => ({
      status: 200,
      json: {
        data: {
          id: DOC_ID,
          carrier_account_id: ACCOUNT_ID,
          title: 'Hợp đồng GHN 2026',
          version: '2026-Q4',
          effective_from: '2026-10-01',
          effective_to: '2027-09-30',
          status: 'DRAFT',
          file: {
            file_name: 'ghn-2026.pdf',
            mime_type: 'application/pdf',
            size_bytes: 204800,
            checksum_sha256: CHECKSUM,
            scan_status: 'HEURISTIC_PASSED',
          },
          uploaded_by: UPLOADER_ID,
          created_at: '2026-12-05T08:00:00Z',
        },
        meta: { correlation_id: 'corr-doc-detail-1' },
      },
    }),
    { match: API_MATCH }
  );

  await expect(page.getByTestId('rate-contract-detail-card')).toBeVisible();
  await expect(page.getByText('Hợp đồng GHN 2026')).toBeVisible();
  await expect(page.getByTestId('rate-contract-checksum')).toHaveText(CHECKSUM);
  await expect(page.getByTestId('rate-contract-scan-status')).toHaveText('HEURISTIC_PASSED');

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
});

test('handles 404, 403, and 401 safely without echoing raw server text', async ({ page }) => {
  allow(page, 404);
  allow(page, 403);
  allow(page, 401);
  let call = 0;
  await serve(
    page,
    () => {
      call += 1;
      if (call === 1) return failure(404, 'RATE_CONTRACT_DOCUMENT_NOT_FOUND');
      if (call === 2) return failure(403, 'FORBIDDEN');
      return failure(401, 'SESSION_INVALID');
    },
    { match: API_MATCH }
  );

  await expect(page.getByTestId('rate-contract-not-found')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);

  await page.getByRole('button', { name: 'Tải lại' }).click();
  await expect(
    page.getByText('Bạn không có quyền xem tài liệu hợp đồng cước vận chuyển.')
  ).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);

  await page.getByRole('button', { name: 'Tải lại' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

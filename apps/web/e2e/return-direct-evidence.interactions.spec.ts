import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const RETURN_ID = '11111111-1111-4111-8111-111111111111';
const EVIDENCE_ID = '22222222-2222-4222-8222-222222222222';
const ATTACHMENT_ID = '33333333-3333-4333-8333-333333333333';
const ACTOR_ID = '44444444-4444-4444-8444-444444444444';
const CID = '55555555-5555-4555-8555-555555555555';
const SHA = 'c'.repeat(64);
const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { ReturnDirectEvidencePanel } from './src/features/return-direct-evidence/ReturnDirectEvidencePanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/returns/${RETURN_ID}/direct-evidence');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        AppShell,
        { defaultOpen: true },
        React.createElement(ReturnDirectEvidencePanel, { returnId: '${RETURN_ID}' })
      )
    )
  );
};`;

registerLedgerHarness(APP);

const API_MATCH = new RegExp(`/api/v1/returns/${RETURN_ID}/direct-evidence`);

test('lists empty evidence, captures original PNG with Idempotency-Key and checksum, and passes axe', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let sawIdemKey = '';
  let sawMime = '';

  await serve(
    page,
    (_url, route) => {
      const req = route.request();
      if (req.method() === 'GET') {
        return {
          status: 200,
          json: {
            success: true,
            data: [],
            meta: { correlation_id: CID },
          },
        };
      }
      if (req.method() === 'POST') {
        sawIdemKey = req.headers()['idempotency-key'] ?? '';
        const parsed = JSON.parse(req.postData() ?? '{}') as { mime_type?: string };
        sawMime = parsed.mime_type ?? '';
        return {
          status: 201,
          json: {
            success: true,
            data: {
              id: EVIDENCE_ID,
              return_id: RETURN_ID,
              attachment_id: ATTACHMENT_ID,
              waybill: 'GHNRET999',
              actor_user_id: ACTOR_ID,
              server_captured_at: '2026-12-06T01:35:00.000Z',
              checksum_sha256: SHA,
              file_size: TINY_PNG.length,
              mime_type: 'image/png',
            },
            meta: { correlation_id: CID },
          },
        };
      }
      return failure(404, 'RETURN_NOT_FOUND');
    },
    { match: API_MATCH }
  );

  await expect(
    page.getByText('Chưa có bằng chứng trực tiếp nào cho phiếu hoàn này.')
  ).toBeVisible();

  await page.getByLabel(/Chọn ảnh PNG gốc/).setInputFiles({
    name: 'parcel-evidence.png',
    mimeType: 'image/png',
    buffer: TINY_PNG,
  });
  await page.getByRole('button', { name: 'Ghi nhận bằng chứng trực tiếp' }).click();

  await expect(page.getByText(/Đã ghi nhận bằng chứng cho vận đơn GHNRET999/)).toBeVisible();
  await expect(page.getByRole('cell', { name: 'GHNRET999', exact: true })).toBeVisible();
  expect(sawIdemKey.length).toBeGreaterThan(0);
  expect(sawMime).toBe('image/png');

  const history = page.getByRole('region', { name: 'Bảng bằng chứng đã ghi nhận' });
  await page.getByRole('button', { name: 'Làm mới', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(history).toBeFocused();
  await expect(history).toHaveAttribute('tabindex', '0');

  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows safe 403 panel without echoing raw server text', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await expect(page.getByText(/shipment:receive_return/)).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

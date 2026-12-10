import { createHash } from 'node:crypto';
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

const CAPTURED = {
  id: EVIDENCE_ID,
  return_id: RETURN_ID,
  attachment_id: ATTACHMENT_ID,
  waybill: 'GHNRET999',
  actor_user_id: ACTOR_ID,
  server_captured_at: '2026-12-06T01:35:00.000Z',
  checksum_sha256: SHA,
  file_size: TINY_PNG.length,
  mime_type: 'image/png',
};

const submittedPng = {
  name: 'parcel-evidence.png',
  mimeType: 'image/png',
  buffer: TINY_PNG,
};

test('lists empty evidence, captures original PNG with Idempotency-Key and checksum, and passes axe', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let sawIdemKey = '';
  let sawBody: unknown;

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
        sawBody = req.postDataJSON();
        return {
          status: 201,
          json: {
            success: true,
            data: CAPTURED,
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

  const upload = page.getByLabel('Chọn ảnh PNG gốc của kiện hoàn');
  await upload.setInputFiles(submittedPng);
  const digest = createHash('sha256').update(TINY_PNG).digest('hex');
  await expect(page.getByText('Sẵn sàng để lưu', { exact: true })).toBeVisible();
  await expect(page.getByText(`SHA-256: ${digest}`, { exact: true })).toBeHidden();
  await expect(page.getByText(/Idempotency-Key/)).toHaveCount(0);
  const capture = page.getByRole('region', {
    name: 'Chụp / tải ảnh bằng chứng trực tiếp (PNG gốc)',
  });
  await capture.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(capture.getByText(`SHA-256: ${digest}`, { exact: true })).toBeVisible();
  await capture.getByRole('button', { name: 'Ghi nhận bằng chứng trực tiếp' }).click();

  await expect(page.getByText(/Đã ghi nhận bằng chứng cho vận đơn GHNRET999/)).toBeVisible();
  await expect(page.getByRole('cell', { name: 'GHNRET999', exact: true })).toBeVisible();
  expect(sawIdemKey.length).toBeGreaterThan(0);
  expect(sawBody).toEqual({
    file_name: submittedPng.name,
    mime_type: 'image/png',
    content_base64: TINY_PNG.toString('base64'),
    checksum_sha256: digest,
  });

  const history = page.getByRole('region', { name: 'Bảng bằng chứng đã ghi nhận' });
  await expect(history.getByRole('row', { name: /GHNRET999/ })).toHaveClass(/\bgrid\b/);
  await expect(history.getByRole('cell', { name: 'Người dùng · …444444' })).toBeVisible();
  await expect(history).not.toContainText(ACTOR_ID);
  await expect(history).not.toContainText(/image\/png|UUID/);
  await expect(page.getByText(sawIdemKey, { exact: true })).toHaveCount(0);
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

  const forbidden = page.getByTestId('state-forbidden');
  await expect(forbidden).toContainText(
    'Tài khoản chưa được cấp quyền nhận hàng hoàn và chụp bằng chứng.'
  );
  await expect(forbidden).not.toContainText(/shipment:receive_return|iam:shop_config/);
  await expect(forbidden.getByText('corr-403', { exact: true })).toBeHidden();
  await forbidden.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(forbidden.getByText('corr-403', { exact: true })).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  const signedOut = page.getByTestId('signed-out');
  await expect(signedOut).toBeVisible();
  await expect(signedOut.getByText('corr-401', { exact: true })).toBeHidden();
  await signedOut.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(signedOut.getByText('corr-401', { exact: true })).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('resends the same PNG and key after a retryable error without exposing the key', async ({
  page,
}) => {
  allow(page, 503);
  const writes: { key: string; body: unknown }[] = [];
  await serve(
    page,
    (_url, route) => {
      const request = route.request();
      if (request.method() === 'GET') {
        return { status: 200, json: { success: true, data: [], meta: { correlation_id: CID } } };
      }
      writes.push({
        key: request.headers()['idempotency-key'] ?? '',
        body: request.postDataJSON(),
      });
      if (writes.length === 1) return failure(503, 'SERVICE_UNAVAILABLE');
      return {
        status: 201,
        json: { success: true, data: CAPTURED, meta: { correlation_id: CID } },
      };
    },
    { match: API_MATCH }
  );
  const capture = page.getByRole('region', {
    name: 'Chụp / tải ảnh bằng chứng trực tiếp (PNG gốc)',
  });
  await capture.getByLabel('Chọn ảnh PNG gốc của kiện hoàn').setInputFiles(submittedPng);
  await capture.getByRole('button', { name: 'Ghi nhận bằng chứng trực tiếp' }).click();
  const notice = capture.getByRole('alert');
  await expect(notice.getByText('corr-503', { exact: true })).toBeHidden();
  await notice.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(notice.getByText('corr-503', { exact: true })).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0].key).not.toBe('');
  await expect(capture.getByText(writes[0].key, { exact: true })).toHaveCount(0);
  await notice.getByRole('button', { name: 'Gửi lại với cùng khóa chống trùng' }).click();
  await expect(capture.getByText(/Đã ghi nhận bằng chứng cho vận đơn GHNRET999/)).toBeVisible();
  expect(writes).toEqual([writes[0], writes[0]]);
});

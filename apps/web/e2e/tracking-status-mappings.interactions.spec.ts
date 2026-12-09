import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const VERSION_ID = '11111111-1111-4111-8111-111111111111';
const API_MATCH =
  /\/api\/v1\/(?:admin\/tracking-status-mappings\/(?:unmapped-statuses|versions)|tracking\/status-mappings\/resolve)/;

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { TrackingStatusMappingsPanel } from './src/features/tracking-status-mappings/TrackingStatusMappingsPanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState(null, '', '/admin/tracking-status-mappings');
  createRoot(document.getElementById('root')).render(
    <AuthProvider><AppShell defaultOpen><TrackingStatusMappingsPanel /></AppShell></AuthProvider>
  );
};`;

registerLedgerHarness(APP);

test('lists unmapped queue, stages a raw status into a published version, resolves status, and passes axe', async ({
  page,
}) => {
  let published = false;
  let capturedPublishBody: Record<string, unknown> | null = null;

  await serve(
    page,
    (url, route) => {
      const req = route.request();
      if (url.pathname.endsWith('/unmapped-statuses') && req.method() === 'GET') {
        return {
          status: 200,
          json: {
            data: [
              {
                carrier_code: 'GHTK',
                raw_status: '13',
                first_seen_at: '2026-12-05T10:00:00.000Z',
                last_seen_at: '2026-12-06T01:00:00.000Z',
                seen_count: 5,
                last_reason: 'RAW_STATUS_NOT_MAPPED',
                current: published
                  ? {
                      carrier_code: 'GHTK',
                      raw_status: '13',
                      disposition: 'MAPPED',
                      canonical_status: 'DELIVERY_FAILED',
                      reason: null,
                      mapping_version: 'GHTK-2026-12-06',
                      effective_from: '2026-12-06T01:50:00.000Z',
                      resolved_at: '2026-12-06T01:51:00.000Z',
                    }
                  : {
                      carrier_code: 'GHTK',
                      raw_status: '13',
                      disposition: 'UNMAPPED',
                      canonical_status: null,
                      reason: 'RAW_STATUS_NOT_MAPPED',
                      mapping_version: 'CAR-01-2026-10-31',
                      effective_from: '0001-01-01T00:00:00.000Z',
                      resolved_at: '2026-12-06T01:45:00.000Z',
                    },
              },
            ],
            meta: {
              correlation_id: 'corr-trk03-list',
              carrier_code: null,
              page: 1,
              page_size: 50,
              total: 1,
            },
          },
        };
      }
      if (url.pathname.endsWith('/versions') && req.method() === 'POST') {
        capturedPublishBody = req.postDataJSON() as Record<string, unknown>;
        published = true;
        return {
          status: 201,
          json: {
            data: {
              id: VERSION_ID,
              carrier_code: 'GHTK',
              version: 'GHTK-2026-12-06',
              effective_from: '2026-12-06T01:50:00.000Z',
              source: 'GHTK Spec',
              evidence_ref: 'TICKET-TRK-13',
              entries: [{ raw_status: '13', canonical_status: 'DELIVERY_FAILED' }],
              created_at: '2026-12-06T01:50:00.000Z',
            },
            meta: { correlation_id: 'corr-trk03-pub' },
          },
        };
      }
      return { status: 404, json: {} };
    },
    { match: API_MATCH }
  );

  await expect(page.getByText('UNMAPPED (RAW_STATUS_NOT_MAPPED)')).toBeVisible();
  await page.getByRole('button', { name: 'Đưa vào bản phát hành' }).click();
  await page.getByLabel('Nhãn phiên bản (1–40 ký tự)').fill('GHTK-2026-12-06');
  await page.getByLabel('Nguồn ánh xạ (source)').fill('GHTK Spec');
  await page.getByLabel('Tham chiếu bằng chứng (evidence_ref)').fill('TICKET-TRK-13');
  await page.getByRole('button', { name: 'Phát hành phiên bản ánh xạ' }).click();
  await expect(page.getByRole('alert')).toContainText('Chọn trạng thái chuẩn cho dòng 1');
  expect(capturedPublishBody).toBeNull();
  await page.getByRole('button', { name: 'Thêm dòng ánh xạ' }).click();
  await expect(page.getByLabel('Trạng thái chuẩn #2')).toHaveValue('');
  await page.getByRole('button', { name: 'Xóa', exact: true }).last().click();
  await page.getByLabel('Trạng thái chuẩn #1').selectOption('DELIVERY_FAILED');
  await page.getByRole('button', { name: 'Phát hành phiên bản ánh xạ' }).click();

  await expect(page.getByText(/Đã phát hành phiên bản GHTK-2026-12-06/)).toBeVisible();
  await expect(page.getByText('MAPPED → DELIVERY_FAILED (GHTK-2026-12-06)')).toBeVisible();
  expect(capturedPublishBody).toMatchObject({
    carrier_code: 'GHTK',
    entries: [{ raw_status: '13', canonical_status: 'DELIVERY_FAILED' }],
  });

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('shows safe 403 panel for non-platform-admin users without echoing raw server text', async ({
  page,
}) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  await expect(page.getByText(/PLATFORM_ADMIN/i)).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('a rejected publish or lookup marks, describes and focuses the bad field without sending', async ({
  page,
}) => {
  const writes: string[] = [];
  await serve(
    page,
    (url, route) => {
      if (url.pathname.endsWith('/unmapped-statuses')) {
        return {
          status: 200,
          json: {
            data: [],
            meta: { correlation_id: 'c', carrier_code: null, page: 1, page_size: 50, total: 0 },
          },
        };
      }
      writes.push(`${route.request().method()} ${url.pathname}`);
      return { status: 404, json: {} };
    },
    { match: API_MATCH }
  );

  const publish = page.getByRole('button', { name: 'Phát hành phiên bản ánh xạ' });
  const canonical = page.getByLabel('Trạng thái chuẩn #1');
  await publish.click();
  await expect(canonical).toHaveAttribute('aria-invalid', 'true');
  await expect(canonical).toHaveAttribute('aria-describedby', 'trk03-publish-error');
  await expect(canonical).toBeFocused();
  await expect(page.locator('#trk03-publish-error')).toHaveAttribute('role', 'alert');

  await canonical.selectOption('DELIVERY_FAILED');
  await expect(canonical).not.toHaveAttribute('aria-invalid', 'true');
  await publish.click();
  const version = page.getByLabel('Nhãn phiên bản (1–40 ký tự)');
  await expect(version).toHaveAttribute('aria-invalid', 'true');
  await expect(version).toBeFocused();

  const raw = page.getByLabel('Raw status', { exact: true });
  await page.getByRole('button', { name: 'Tra cứu trạng thái' }).click();
  await expect(raw).toHaveAttribute('aria-invalid', 'true');
  await expect(raw).toHaveAttribute('aria-describedby', 'trk03-resolve-error');
  await expect(raw).toBeFocused();
  await raw.fill('13');
  await expect(raw).not.toHaveAttribute('aria-invalid', 'true');
  expect(writes).toEqual([]);
});

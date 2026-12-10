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
      if (url.pathname.endsWith('/status-mappings/resolve') && req.method() === 'GET') {
        expect(Object.fromEntries(url.searchParams)).toEqual({
          carrier_code: 'GHTK',
          raw_status: '13',
        });
        return {
          status: 200,
          json: {
            data: {
              carrier_code: 'GHTK',
              raw_status: '13',
              disposition: 'MAPPED',
              canonical_status: 'DELIVERY_FAILED',
              reason: null,
              mapping_version: 'GHTK-2026-12-06',
              effective_from: '2026-12-06T01:50:00.000Z',
              resolved_at: '2026-12-06T01:51:00.000Z',
            },
            meta: { correlation_id: 'corr-trk03-resolve' },
          },
        };
      }
      return { status: 404, json: {} };
    },
    { match: API_MATCH }
  );

  const table = page.getByRole('table', { name: 'Trạng thái hãng cần đối chiếu' });
  const queueRow = table.getByRole('row', { name: /GHTK/ });
  await expect(queueRow.getByText('Chưa ánh xạ', { exact: true })).toHaveAttribute(
    'data-tone',
    'warn'
  );
  await expect(
    queueRow.getByRole('cell', { name: 'Chưa có quy tắc cho mã này', exact: true })
  ).toBeVisible();
  await expect(queueRow.getByText('13', { exact: true })).toHaveAttribute('title', '13');
  await expect(queueRow).not.toContainText('RAW_STATUS_NOT_MAPPED');
  await queueRow.getByRole('button', { name: 'Đưa vào bản phát hành' }).click();
  await page.getByLabel('Nhãn phiên bản (1–40 ký tự)').fill('GHTK-2026-12-06');
  await page.getByLabel('Nguồn ánh xạ').fill('GHTK Spec');
  await page.getByLabel('Tham chiếu bằng chứng').fill('TICKET-TRK-13');
  await page.getByRole('button', { name: 'Phát hành phiên bản ánh xạ' }).click();
  await expect(page.getByRole('alert')).toContainText('Chọn trạng thái chuẩn cho dòng 1');
  expect(capturedPublishBody).toBeNull();
  await page.getByRole('button', { name: 'Thêm dòng ánh xạ' }).click();
  await expect(page.getByLabel('Trạng thái chuẩn #2')).toHaveValue('');
  await page.getByRole('button', { name: 'Xóa', exact: true }).last().click();
  await page.getByLabel('Trạng thái chuẩn #1').selectOption('DELIVERY_FAILED');
  await page.getByRole('button', { name: 'Phát hành phiên bản ánh xạ' }).click();

  await expect(page.getByText(/Đã phát hành phiên bản GHTK-2026-12-06/)).toBeVisible();
  await expect(queueRow.getByText('Giao thất bại', { exact: true })).toHaveAttribute(
    'data-tone',
    'risk'
  );
  await expect(queueRow.getByText('GHTK-2026-12-06', { exact: true })).toBeVisible();
  await expect(queueRow).not.toContainText('DELIVERY_FAILED');
  expect(capturedPublishBody).toMatchObject({
    carrier_code: 'GHTK',
    entries: [{ raw_status: '13', canonical_status: 'DELIVERY_FAILED' }],
  });

  const lookup = page.getByRole('region', { name: 'Tra cứu thử ánh xạ theo thời điểm' });
  await lookup.getByLabel('Hãng', { exact: true }).selectOption('GHTK');
  await lookup.getByLabel('Mã gốc của hãng', { exact: true }).fill('13');
  await lookup.getByRole('button', { name: 'Tra cứu trạng thái' }).click();
  const result = lookup.getByRole('status');
  await expect(result.getByText('Giao thất bại', { exact: true })).toHaveAttribute(
    'data-tone',
    'risk'
  );
  await expect(result).toContainText('08:51 06/12/2026');
  await expect(result).not.toContainText('DELIVERY_FAILED');
  const support = result.getByText('corr-trk03-resolve', { exact: true });
  await expect(support).toHaveCount(1);
  await expect(support).toBeHidden();
  await result.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(support).toBeVisible();
  await result.getByText('Chi tiết kỹ thuật', { exact: true }).click();

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations).toEqual([]);
});

test('390px: filters by the same carrier key and stages from the stacked card without writing', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const requests: [string, string | null][] = [];
  const raw = 'carrier_code_waiting_at_counter';
  await serve(
    page,
    (url, route) => {
      requests.push([route.request().method(), url.searchParams.get('carrier_code')]);
      const carrier = url.searchParams.get('carrier_code');
      return {
        status: 200,
        json: {
          data: [
            {
              carrier_code: 'VIETTEL_POST',
              raw_status: raw,
              seen_count: 4,
              first_seen_at: '2026-12-05T01:00:00.000Z',
              last_seen_at: '2026-12-06T01:00:00.000Z',
              last_reason: 'NO_EFFECTIVE_VERSION',
              current: {
                carrier_code: 'VIETTEL_POST',
                raw_status: raw,
                disposition: 'UNMAPPED',
                reason: 'NO_EFFECTIVE_VERSION',
                canonical_status: null,
                mapping_version: null,
                effective_from: null,
                resolved_at: '2026-12-06T01:45:00.000Z',
              },
            },
          ],
          meta: {
            correlation_id: 'corr-trk03-mobile',
            carrier_code: carrier,
            page: 1,
            page_size: 50,
            total: 1,
          },
        },
      };
    },
    { match: API_MATCH }
  );

  const list = page.getByRole('list', { name: 'Trạng thái hãng cần đối chiếu' });
  const card = list.getByRole('listitem');
  await expect(card.getByText('Viettel Post', { exact: true })).toBeVisible();
  await expect(card.getByText(raw, { exact: true })).toHaveAttribute('title', raw);
  await expect(card.getByText('Chưa ánh xạ', { exact: true })).toHaveAttribute('data-tone', 'warn');
  await expect(page.getByRole('table', { name: 'Trạng thái hãng cần đối chiếu' })).toHaveCount(0);
  await page.getByLabel('Lọc hãng vận chuyển', { exact: true }).selectOption('VIETTEL_POST');
  await expect(page.getByText('Lọc hãng vận chuyển: Viettel Post', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: 'Đưa vào bản phát hành' }).click();
  await expect(page.getByLabel('Mã gốc của hãng #1 (giữ nguyên hoa/thường)')).toHaveValue(raw);
  await expect(page.locator('#trk03-pub-carrier')).toHaveValue('VIETTEL_POST');
  expect(requests).toEqual([
    ['GET', null],
    ['GET', 'VIETTEL_POST'],
  ]);
});

test('shows safe 403 panel for non-platform-admin users without echoing raw server text', async ({
  page,
}) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), { match: API_MATCH });

  const forbidden = page.getByTestId('state-forbidden');
  await expect(
    forbidden.getByRole('heading', { name: 'Chỉ quản trị viên nền tảng mới có quyền xem' })
  ).toBeVisible();
  await expect(forbidden).not.toContainText('PLATFORM_ADMIN');
  const support = forbidden.getByText('corr-403', { exact: true });
  await expect(support).toHaveCount(1);
  await expect(support).toBeHidden();
  await forbidden.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(support).toBeVisible();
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

  const raw = page.getByLabel('Mã gốc của hãng', { exact: true });
  await page.getByRole('button', { name: 'Tra cứu trạng thái' }).click();
  await expect(raw).toHaveAttribute('aria-invalid', 'true');
  await expect(raw).toHaveAttribute('aria-describedby', 'trk03-resolve-error');
  await expect(raw).toBeFocused();
  await raw.fill('13');
  await expect(raw).not.toHaveAttribute('aria-invalid', 'true');
  expect(writes).toEqual([]);
});

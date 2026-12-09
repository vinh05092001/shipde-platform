import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { allow, failure, registerLedgerHarness, SECRET, serve } from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import Page from './src/app/tracking/page';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/tracking');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(AppShell, { defaultOpen: true }, React.createElement(Page))
    )
  );
};`;

registerLedgerHarness(APP);

const SHIPMENT_ID = '11111111-1111-4111-8111-111111111111';
const ORDER_ID = '22222222-2222-4222-8222-222222222222';
const EVENT_1 = '33333333-3333-4333-8333-333333333333';
const EVENT_2 = '44444444-4444-4444-8444-444444444444';
const API_MATCH = /\/api\/v1\/(?:tracking\/waybills\/|shipments\/[^/]+\/tracking\/events)/;

test('looks up normalized waybill, paginates older events via cursor, and passes axe', async ({
  page,
}) => {
  const seenUrls: string[] = [];
  await serve(
    page,
    (url) => {
      seenUrls.push(url.toString());
      if (url.pathname.includes('/tracking/waybills/')) {
        return {
          status: 200,
          json: {
            data: {
              shipment_id: SHIPMENT_ID,
              order_id: ORDER_ID,
              carrier_code: 'GHN',
              tracking_code: 'GHN-2026-001',
              current_status: 'IN_TRANSIT',
              current_status_source: 'EVENT',
              current_status_at: '2026-12-06T01:00:00Z',
              recorded_status: 'PICKING',
              freshness: {
                state: 'FRESH',
                last_received_at: '2026-12-06T01:05:00Z',
                stale_after_hours: 24,
              },
              events: [
                {
                  id: EVENT_1,
                  raw_status: 'transporting',
                  normalized_status: 'IN_TRANSIT',
                  occurred_at: '2026-12-06T01:00:00Z',
                  received_at: '2026-12-06T01:05:00Z',
                  source: 'WEBHOOK',
                },
              ],
              events_total: 2,
              events_truncated: true,
            },
            meta: {
              correlation_id: 'corr-wb-1',
              evaluated_at: '2026-12-06T02:00:00Z',
            },
          },
        };
      }
      expect(url.searchParams.get('before')).toBe(EVENT_1);
      expect(url.searchParams.get('limit')).toBe('50');
      return {
        status: 200,
        json: {
          data: {
            shipment_id: SHIPMENT_ID,
            events: [
              {
                id: EVENT_2,
                raw_status: 'picked',
                normalized_status: 'PICKING',
                occurred_at: '2026-12-05T10:00:00Z',
                received_at: '2026-12-05T10:02:00Z',
                source: 'POLLING',
              },
            ],
            next_cursor: null,
          },
          meta: {
            correlation_id: 'corr-wb-page-2',
            page_size: 50,
          },
        },
      };
    },
    { match: API_MATCH }
  );

  const input = page.getByLabel('Mã vận đơn', { exact: true });
  await page.locator('button[type="submit"]').click();
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(input).toBeFocused();
  await input.fill('!invalid');
  await page.locator('button[type="submit"]').click();
  await expect(input).toHaveAccessibleDescription(/128/);
  expect(seenUrls).toEqual([]);
  await page.getByLabel('Mã vận đơn', { exact: true }).fill(' ghn-2026-001 ');
  await page.getByLabel('Hãng vận chuyển').selectOption('GHN');
  await page.getByRole('button', { name: 'Tra vận đơn' }).click();

  await expect(page.getByTestId('waybill-tracking-result')).toBeVisible();
  await expect(page.getByTestId('waybill-tracking-code')).toHaveText('GHN-2026-001');
  await expect(page.getByTestId('waybill-recorded-mismatch')).toContainText('Đang lấy hàng');
  await expect(page.getByTestId(`tracking-event-${EVENT_1}`)).toBeVisible();
  await expect(page.getByTestId('tracking-events').locator('[aria-current="step"]')).toHaveCount(1);
  await expect(page.getByTestId('waybill-tracking-result')).not.toContainText(ORDER_ID);
  await expect(page.getByTestId('waybill-tracking-result')).not.toContainText('corr-wb-1');
  expect(seenUrls[0]).toContain('/api/v1/tracking/waybills/GHN-2026-001?carrier=GHN');

  await page.getByTestId('waybill-load-more').click();
  await expect(page.getByTestId(`tracking-event-${EVENT_2}`)).toBeVisible();
  await expect(page.getByTestId('waybill-load-more')).toHaveCount(0);

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
});

test('shows clean 404, 403, and 401 states without echoing raw server text', async ({ page }) => {
  allow(page, 404);
  allow(page, 403);
  allow(page, 401);
  let call = 0;
  await serve(
    page,
    () => {
      call += 1;
      if (call === 1) return failure(404, 'RESOURCE_NOT_FOUND');
      if (call === 2) return failure(403, 'FORBIDDEN');
      return failure(401, 'SESSION_INVALID');
    },
    { match: API_MATCH }
  );

  await page.getByLabel('Mã vận đơn', { exact: true }).fill('GHN-MISSING');
  await page.getByRole('button', { name: 'Tra vận đơn' }).click();
  await expect(page.getByTestId('waybill-not-found')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);

  await page.getByRole('button', { name: 'Tra vận đơn' }).click();
  await expect(
    page.getByText(
      'Vai trò của bạn chưa được cấp quyền theo dõi vận đơn và ngoại lệ (shipment:track_exceptions).'
    )
  ).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);

  await page.getByRole('button', { name: 'Tra vận đơn' }).click();
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('an empty lookup marks, describes and focuses the waybill field without sending', async ({
  page,
}) => {
  const seen: string[] = [];
  await serve(
    page,
    (url) => {
      seen.push(url.pathname);
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    { match: API_MATCH }
  );

  const input = page.getByLabel('Mã vận đơn', { exact: true });
  await page.getByRole('button', { name: 'Tra vận đơn' }).click();
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(input).toHaveAttribute('aria-describedby', 'waybill-form-error');
  await expect(input).toBeFocused();
  await expect(page.locator('#waybill-form-error')).toHaveAttribute('role', 'alert');
  await input.fill('GHN');
  await expect(input).not.toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#waybill-form-error')).toHaveCount(0);
  expect(seen).toEqual([]);
});

test('restores same-carrier lookups in browser history without persisting typed codes', async ({
  page,
}) => {
  const first = 'SYNTHETIC-UNKNOWN-01';
  const second = 'SYNTHETIC-UNKNOWN-02';
  const lookups: string[] = [];
  allow(page, 404);
  await serve(
    page,
    (url) => {
      lookups.push(`${url.pathname.split('/').at(-1)}${url.search}`);
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    { match: API_MATCH }
  );

  const input = page.getByLabel('Mã vận đơn', { exact: true });
  const carrier = page.getByLabel('Hãng vận chuyển');
  const result = page.getByTestId('waybill-not-found');
  const submit = page.getByRole('button', { name: 'Tra vận đơn' });
  await carrier.selectOption('GHN');
  for (const code of [first, second]) {
    await input.fill(code);
    await submit.click();
    await expect(result).toContainText(code);
    await expect(page).toHaveURL(/\/tracking\?carrier=GHN$/);
    const state = await page.evaluate(() => JSON.stringify(window.history.state));
    expect(state).not.toContain(first);
    expect(state).not.toContain(second);
  }

  await input.fill('UNSUBMITTED-DRAFT');
  await page.goBack();
  await expect(input).toHaveValue(first);
  await expect(carrier).toHaveValue('GHN');
  await expect(result).toContainText(first);

  await page.goForward();
  await expect(input).toHaveValue(second);
  await expect(result).toContainText(second);
  expect(lookups).toEqual([first, second, first, second].map((code) => `${code}?carrier=GHN`));

  await page.goBack();
  await expect(result).toContainText(first);
  await page.goBack();
  await expect(input).toHaveValue('');
  await expect(carrier).toHaveValue('');
  await expect(result).toHaveCount(0);
});

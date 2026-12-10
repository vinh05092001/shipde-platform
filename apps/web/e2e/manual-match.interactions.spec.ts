import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import {
  allow,
  failure,
  problems,
  registerLedgerHarness,
  SECRET,
  serve,
} from './cod-ledger-harness';

test.describe.configure({ mode: 'serial' });

const IMPORT_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const LINE_ID = '33333333-3333-4333-8333-333333333333';
const MATCH_ID = '44444444-4444-4444-8444-444444444444';
const SHIPMENT_ID = '55555555-5555-4555-8555-555555555555';
const ACTOR_ID = '66666666-6666-4666-8666-666666666666';

const APP = `import React from 'react';
import { createRoot } from 'react-dom/client';
import { ManualMatchQueuePanel } from './src/features/manual-match/ManualMatchQueuePanel';
import { AuthProvider } from './src/context/AuthContext';
import { AppShell } from './src/components/shell/AppShell';
window.mountLedger = () => {
  window.history.replaceState({}, '', '/reconciliation/imports/${IMPORT_ID}/match-queue');
  createRoot(document.getElementById('root')).render(
    React.createElement(
      AuthProvider,
      null,
      React.createElement(
        AppShell,
        { defaultOpen: true },
        React.createElement(ManualMatchQueuePanel, { importId: '${IMPORT_ID}' })
      )
    )
  );
};`;

registerLedgerHarness(APP);

const API_MATCH = /\/api\/v1\/carrier-statement/;

test('links an OPEN line, switches to LINKED tab, unlinks with reason, and passes axe', async ({
  page,
}) => {
  let linked = false;

  await serve(
    page,
    (url, route) => {
      const method = route.request().method();
      if (
        method === 'GET' &&
        url.pathname === `/api/v1/carrier-statements/imports/${IMPORT_ID}/match-queue`
      ) {
        const state = url.searchParams.get('state') || 'OPEN';
        const items =
          state === 'OPEN'
            ? linked
              ? []
              : [
                  {
                    line_id: LINE_ID,
                    row_number: 7,
                    status: 'VALID',
                    waybill: 'GHN112233',
                    source_order_id: 'DH-7',
                    batch_ref: 'B-1',
                    reported_on: '2026-12-05',
                    auto_match: { status: 'NO_MATCH', reason: 'NO_CANDIDATE' },
                    active_match: null,
                  },
                ]
            : linked
              ? [
                  {
                    line_id: LINE_ID,
                    row_number: 7,
                    status: 'VALID',
                    waybill: 'GHN112233',
                    source_order_id: 'DH-7',
                    batch_ref: 'B-1',
                    reported_on: '2026-12-05',
                    auto_match: { status: 'NO_MATCH', reason: 'NO_CANDIDATE' },
                    active_match: {
                      id: MATCH_ID,
                      shipment_id: SHIPMENT_ID,
                      shipment_in_scope: true,
                      link_reason: 'HVC đổi mã vận đơn phụ',
                      linked_by: ACTOR_ID,
                      linked_at: '2026-12-05T10:00:00.000Z',
                    },
                  },
                ]
              : [];
        return {
          status: 200,
          json: {
            data: {
              import_id: IMPORT_ID,
              carrier_account_id: ACCOUNT_ID,
              state,
              items,
              next_cursor: null,
            },
            meta: { correlation_id: `corr-q-${state}` },
          },
        };
      }
      if (
        method === 'POST' &&
        url.pathname === `/api/v1/carrier-statement-lines/${LINE_ID}/matches`
      ) {
        linked = true;
        return {
          status: 201,
          json: {
            data: {
              id: MATCH_ID,
              line_id: LINE_ID,
              import_id: IMPORT_ID,
              carrier_account_id: ACCOUNT_ID,
              shipment_id: SHIPMENT_ID,
              status: 'LINKED',
              link_reason: 'HVC đổi mã vận đơn phụ',
              linked_by: ACTOR_ID,
              linked_at: '2026-12-05T10:00:00.000Z',
              unlink_reason: null,
              unlinked_by: null,
              unlinked_at: null,
            },
            meta: { correlation_id: 'corr-link-1' },
          },
        };
      }
      if (
        method === 'POST' &&
        url.pathname === `/api/v1/carrier-statement-line-matches/${MATCH_ID}/unlink`
      ) {
        linked = false;
        return {
          status: 200,
          json: {
            data: {
              id: MATCH_ID,
              line_id: LINE_ID,
              import_id: IMPORT_ID,
              carrier_account_id: ACCOUNT_ID,
              shipment_id: SHIPMENT_ID,
              status: 'UNLINKED',
              link_reason: 'HVC đổi mã vận đơn phụ',
              linked_by: ACTOR_ID,
              linked_at: '2026-12-05T10:00:00.000Z',
              unlink_reason: 'Gán nhầm vận đơn',
              unlinked_by: ACTOR_ID,
              unlinked_at: '2026-12-05T10:05:00.000Z',
            },
            meta: { correlation_id: 'corr-unlink-1' },
          },
        };
      }
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    { match: API_MATCH }
  );

  await expect(page.getByText('GHN112233')).toBeVisible();
  await page.getByRole('button', { name: 'Liên kết vận đơn' }).click();
  await page.getByLabel('Mã vận đơn cần liên kết', { exact: true }).fill(SHIPMENT_ID);
  await page.getByLabel('Lý do khớp thủ công (3–500 ký tự)').fill('HVC đổi mã vận đơn phụ');
  await page.getByRole('button', { name: 'Xác nhận liên kết' }).click();
  await expect(page.getByText(/Đã liên kết thủ công dòng bảng kê/)).toBeVisible();

  await page.getByRole('tab', { name: 'Đã khớp thủ công', exact: true }).click();
  await expect(page.getByText(SHIPMENT_ID)).toBeVisible();

  await page.getByRole('button', { name: 'Hủy liên kết' }).click();
  await page.getByLabel('Lý do hủy liên kết (3–500 ký tự)').fill('Gán nhầm vận đơn');
  await page.getByRole('button', { name: 'Xác nhận hủy liên kết' }).click();
  await expect(page.getByText(/Đã hủy liên kết thủ công/)).toBeVisible();

  const a11y = await new AxeBuilder({ page }).analyze();
  expect(a11y.violations).toEqual([]);
});

test('supports arrow, Home, and End keyboard navigation across queue mode tabs', async ({
  page,
}) => {
  const statesRequested: string[] = [];
  let releaseInitialRead!: () => void;
  const initialRead = new Promise<void>((resolve) => (releaseInitialRead = resolve));
  problems.get(page)!.aborts = true;
  await serve(
    page,
    async (url) => {
      const state = url.searchParams.get('state') ?? 'OPEN';
      statesRequested.push(state);
      if (statesRequested.length === 1 && state === 'OPEN') await initialRead;
      return {
        status: 200,
        json: {
          data: {
            import_id: IMPORT_ID,
            carrier_account_id: ACCOUNT_ID,
            state,
            items: [],
            next_cursor: null,
          },
          meta: { correlation_id: `corr-tab-${state}` },
        },
      };
    },
    { match: API_MATCH }
  );

  const openTab = page.getByRole('tab', { name: 'Chờ khớp', exact: true });
  const linkedTab = page.getByRole('tab', { name: 'Đã khớp thủ công', exact: true });

  await expect(openTab).toHaveAttribute('aria-selected', 'true');
  await expect(openTab).toHaveAttribute('tabindex', '0');
  await expect(linkedTab).toHaveAttribute('tabindex', '-1');
  await expect.poll(() => statesRequested).toEqual(['OPEN']);

  await openTab.focus();
  try {
    const [aborted] = await Promise.all([
      page.waitForEvent('requestfailed', {
        predicate: (request) => {
          const url = new URL(request.url());
          return (
            request.method() === 'GET' &&
            url.pathname.endsWith('/match-queue') &&
            url.searchParams.get('state') === 'OPEN'
          );
        },
      }),
      page.keyboard.press('ArrowRight'),
    ]);
    expect(aborted.failure()?.errorText).toBe('net::ERR_ABORTED');
  } finally {
    releaseInitialRead();
  }
  await expect(linkedTab).toBeFocused();
  await expect(linkedTab).toHaveAttribute('aria-selected', 'true');
  await expect(linkedTab).toHaveAttribute('tabindex', '0');
  await expect(openTab).toHaveAttribute('tabindex', '-1');

  await page.keyboard.press('ArrowLeft');
  await expect(openTab).toBeFocused();
  await expect(openTab).toHaveAttribute('aria-selected', 'true');

  await page.keyboard.press('End');
  await expect(linkedTab).toBeFocused();
  await expect(linkedTab).toHaveAttribute('aria-selected', 'true');

  await page.keyboard.press('Home');
  await expect(openTab).toBeFocused();
  await expect(openTab).toHaveAttribute('aria-selected', 'true');
  await expect(
    page.getByRole('heading', { name: 'Các dòng cần khớp thủ công', exact: true })
  ).toBeVisible();

  expect(statesRequested).toContain('LINKED');
});

test('uses the active screen session token even if localStorage token changes in another tab', async ({
  page,
}) => {
  const linkAuthHeaders: string[] = [];
  allow(page);
  await serve(
    page,
    (url, route) => {
      const req = route.request();
      if (url.pathname.endsWith('/match-queue')) {
        return {
          status: 200,
          json: {
            data: {
              import_id: IMPORT_ID,
              carrier_account_id: ACCOUNT_ID,
              state: 'OPEN',
              items: [
                {
                  line_id: LINE_ID,
                  row_number: 7,
                  status: 'VALID',
                  waybill: 'GHN112233',
                  source_order_id: 'DH-7',
                  batch_ref: 'B-1',
                  reported_on: '2026-12-05',
                  auto_match: { status: 'NO_MATCH', reason: 'NO_CANDIDATE' },
                  active_match: null,
                },
              ],
              next_cursor: null,
            },
            meta: { correlation_id: 'corr-open-token' },
          },
        };
      }
      if (
        url.pathname === `/api/v1/carrier-statement-lines/${LINE_ID}/matches` &&
        req.method() === 'POST'
      ) {
        linkAuthHeaders.push(req.headers().authorization ?? '');
        return {
          status: 201,
          json: {
            data: {
              id: MATCH_ID,
              line_id: LINE_ID,
              import_id: IMPORT_ID,
              carrier_account_id: ACCOUNT_ID,
              shipment_id: SHIPMENT_ID,
              status: 'ACTIVE',
              link_reason: 'Kiểm tra cô lập phiên',
              linked_by: ACTOR_ID,
              linked_at: '2026-12-08T02:00:00.000Z',
              unlink_reason: null,
              unlinked_by: null,
              unlinked_at: null,
            },
            meta: { correlation_id: 'corr-link-token' },
          },
        };
      }
      return failure(404, 'RESOURCE_NOT_FOUND');
    },
    { match: API_MATCH }
  );

  await expect(page.getByText('GHN112233')).toBeVisible();

  const originalToken = await page.evaluate(() => window.localStorage.getItem('shipde_token'));
  await page.evaluate(() => {
    window.localStorage.setItem('shipde_token', 'other-tab-account-token');
  });

  await page.getByRole('button', { name: 'Liên kết vận đơn' }).click();
  await page.getByLabel('Mã vận đơn cần liên kết', { exact: true }).fill(SHIPMENT_ID);
  await page.getByLabel('Lý do khớp thủ công (3–500 ký tự)').fill('Kiểm tra cô lập phiên');
  await page.getByRole('button', { name: 'Xác nhận liên kết' }).click();

  await expect.poll(() => linkAuthHeaders).toEqual([`Bearer ${originalToken}`]);
});

test('shows safe 409 IMPORT_NOT_STAGED banner without echoing raw server text', async ({
  page,
}) => {
  allow(page, 409);
  await serve(page, () => failure(409, 'IMPORT_NOT_STAGED'), { match: API_MATCH });

  await expect(
    page.getByText('Bản nhập đang ở trạng thái BLOCKED nên không thể mở hàng đợi khớp thủ công.')
  ).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('401 ends the session cleanly without echoing raw server text', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), { match: API_MATCH });

  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

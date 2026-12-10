import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { AuditDashboard, AuditDashboardFindingItem } from '@shipde/contracts';
import { RULE_CODES } from '../src/features/audit-findings/findings-api';
import { SHIPMENT_STATUS_LABEL } from '../src/features/exceptions/labels';
import { allow, failure, registerLedgerHarness, serve } from './cod-ledger-harness';

const options = { list: '/api/v1/audit-dashboard', at: '/reconciliation/audit-dashboard' };
registerLedgerHarness(`
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import AuditDashboard from './src/app/reconciliation/audit-dashboard/page';
  import { AuthProvider } from './src/context/AuthContext';
  import { AppShell } from './src/components/shell/AppShell';
  window.mountLedger = (at) => {
    window.history.replaceState(null, '', at);
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><AuditDashboard /></AppShell></AuthProvider>);
  };
`);

function dashboard(): AuditDashboard {
  return {
    data_quality: {
      statement_rows: { matched_exact: 41, matched_fuzzy: 8, unmatched: 4, ambiguous: 2 },
      import_lines: { valid: 54, warning: 3, error: 1 },
    },
    shipment_statuses: (
      Object.keys(SHIPMENT_STATUS_LABEL) as AuditDashboard['shipment_statuses'][number]['status'][]
    ).map((status) => ({ status, count: status === 'DELIVERED' ? 48 : 0 })),
    findings: RULE_CODES.map((type) => ({ type, open_count: 3, closed_count: 6 })),
    money_levels: {
      suspected: { count: 7, amount_vnd: 380000 },
      verified: { count: 4, amount_vnd: 240000 },
      carrier_accepted: { count: 3, amount_vnd: 170000 },
      bank_received: { count: 1, amount_vnd: 95000 },
    },
  };
}
const reply = (data: AuditDashboard) => ({
  json: { data, meta: { correlation_id: 'audit-summary' } },
});

test('keeps distinct findings on one waybill and opens the selected finding evidence', async ({
  page,
}) => {
  const item: AuditDashboardFindingItem = {
    finding: {
      finding_id: 'ba4b0666-d94f-4f98-ae52-6379dace9ac6',
      rule: { code: 'D2_FREIGHT', title: 'Lệch cước phí', description: 'Chênh lệch cước hãng' },
      status: 'OPEN',
      amount_vnd: 7500,
      created_at: '2026-11-12T01:00:00Z',
      resolved_at: null,
      evidence: {
        metric: 'FEE_VND',
        expected: 25000,
        observed: 32500,
        observed_source: 'SHIPMENT',
        statement_row: null,
      },
    },
    shipment: {
      shipment_id: 'f6ccea68-4e89-4b7f-a20f-38f76bf17512',
      tracking_code: 'VD-SYN-0821',
      order_code: 'DH-SYN-017',
      carrier_code: 'GHN',
      current_status: 'DELIVERED',
      branch_id: null,
      warehouse_id: null,
      created_at: '2026-11-12T01:00:00Z',
      delivered_at: '2026-11-12T09:00:00Z',
    },
    lineage: { statement_row: null },
    case: null,
    claims: [],
  };
  const statementRef = 'ef88d111-c1b0-4a52-9d3f-bdeed7ce8add';
  const checksum = 'a'.repeat(64);
  const statementRow = { statement_id: statementRef, line_number: 7, fee_type: 'BASE_FREIGHT' };
  const sibling = {
    ...item,
    finding: {
      ...item.finding,
      finding_id: 'caba0983-db96-429b-940c-86d344412791',
      rule: { ...item.finding.rule, code: 'D3_SURCHARGE' as const, title: 'Lệch phụ phí' },
    },
  };
  const requests = await serve(
    page,
    (url) => {
      if (url.pathname === options.list) return reply(dashboard());
      const data = url.pathname.endsWith('/findings')
        ? {
            filters: {
              from: null,
              to: null,
              carrier_code: null,
              type: null,
              status: url.searchParams.get('status'),
            },
            page: 1,
            page_size: 50,
            total: url.searchParams.has('status') ? 0 : 2,
            has_more: false,
            items: url.searchParams.has('status') ? [] : [item, sibling],
          }
        : {
            ...item,
            finding: {
              ...item.finding,
              evidence: {
                ...item.finding.evidence,
                observed_source: 'STATEMENT_ROW',
                statement_row: statementRow,
              },
            },
            lineage: {
              statement_row: {
                ...statementRow,
                statement_row_id: '8f1d366b-a132-43f5-8119-825f7fbfce6e',
                statement_checksum: checksum,
                statement_status: 'RECONCILED',
                statement_period_start: '2026-11-01',
                statement_period_end: '2026-11-30',
                statement_created_at: '2026-11-12T02:00:00Z',
                match_status: 'MATCHED_EXACT',
              },
            },
            sibling_finding_count: 1,
            sibling_findings_truncated: false,
            sibling_findings: [sibling.finding],
          };
      return { json: { data, meta: { correlation_id: 'audit-findings' } } };
    },
    { ...options, match: /\/api\/v1\/audit-dashboard(?:[/?]|$)/ }
  );
  const showFindings = page.getByRole('button', { name: 'Xem danh sách sai lệch' });
  await expect(showFindings).toBeVisible();
  await showFindings.click();
  const list = page.getByRole('region', { name: 'Danh sách sai lệch' });
  await expect(list.getByText('VD-SYN-0821', { exact: true })).toHaveCount(2);
  const openDetail = list.getByRole('button', { name: 'Chi tiết: Lệch cước phí, VD-SYN-0821' });
  await openDetail.click();
  const detail = page.getByRole('region', { name: 'Chi tiết sai lệch' });
  await expect(detail.getByRole('heading', { name: 'Chi tiết sai lệch' })).toBeFocused();
  const evidence = detail.getByRole('list', { name: 'Quy tắc và số liệu sai lệch' });
  await expect(evidence.getByText('32.500 ₫', { exact: true })).toBeVisible();
  await expect(evidence.getByText('25.000 ₫', { exact: true })).toBeVisible();
  await expect(detail.getByText('Lệch phụ phí')).toBeVisible();
  await expect(evidence.getByTestId('finding-row')).toContainText('Cước chính');
  await expect(evidence.getByTestId('finding-row')).toContainText('…ce8add');
  await expect(detail).not.toContainText(statementRef);
  await expect(detail).not.toContainText(checksum);
  await expect(detail).not.toContainText(/D2_FREIGHT|D3_SURCHARGE|BASE_FREIGHT/);
  expect(
    (await new AxeBuilder({ page }).include('#audit-findings-list').analyze()).violations
  ).toEqual([]);
  await list.getByRole('button', { name: 'Đóng chi tiết' }).click();
  await expect(detail).toHaveCount(0);
  await expect(openDetail).toBeFocused();
  await list.getByLabel('Trạng thái sai lệch').selectOption('RESOLVED');
  await expect(list.getByText('Không có sai lệch phù hợp.')).toBeVisible();
  expect(requests.map((url) => url.pathname)).toEqual([
    options.list,
    options.list + '/findings',
    options.list + '/findings/' + item.finding.finding_id,
    options.list + '/findings',
  ]);
  expect(requests.at(-1)?.searchParams.get('status')).toBe('RESOLVED');
});

test('applies Vietnam date and carrier filters, then resets the period', async ({ page }) => {
  const requests = await serve(
    page,
    (url) => {
      const data = dashboard();
      if (url.searchParams.has('carrier_code')) data.money_levels.verified.amount_vnd = 63000;
      return reply(data);
    },
    options
  );
  const evidence = page.getByRole('region', { name: 'Tiền theo mức chứng cứ' });
  await expect(evidence.getByText('240.000 ₫', { exact: true })).toBeVisible();
  const filters = page.getByRole('form', { name: 'Lọc số liệu đối soát' });
  await expect(filters).toBeVisible();
  await filters.getByLabel('Từ ngày').fill('2026-11-01');
  await filters.getByLabel('Đến ngày').fill('2026-11-30');
  expect(requests.map((url) => url.search)).toEqual(['']);
  const apply = filters.getByRole('button', { name: 'Áp dụng bộ lọc' });
  await apply.click();
  await expect(page).toHaveURL(/\?from=2026-11-01&to=2026-11-30$/);
  await filters.getByLabel('Từ ngày').fill('2026-12-01');
  // The draft currently reverses the range. Selecting a carrier uses the last accepted dates.
  await filters.getByLabel('Hãng vận chuyển').selectOption('VIETTEL_POST');
  await expect(evidence.getByText('63.000 ₫', { exact: true })).toBeVisible();
  expect(requests[2]?.search).toBe('?from=2026-11-01&to=2026-11-30&carrier_code=VIETTEL_POST');
  await expect(page).toHaveURL(/\?from=2026-11-01&to=2026-11-30&carrier_code=VIETTEL_POST$/);
  await expect(filters.getByLabel('Từ ngày')).toHaveValue('2026-12-01');
  await filters.getByLabel('Đến ngày').fill('2026-12-15');
  await apply.click();
  await expect(page).toHaveURL(/\?from=2026-12-01&to=2026-12-15&carrier_code=VIETTEL_POST$/);
  await page.goBack();
  await expect(evidence.getByText('63.000 ₫', { exact: true })).toBeVisible();
  await expect(filters.getByLabel('Từ ngày')).toHaveValue('2026-11-01');
  await expect(filters.getByLabel('Đến ngày')).toHaveValue('2026-11-30');
  await page.goForward();
  await expect(evidence.getByText('63.000 ₫', { exact: true })).toBeVisible();
  await expect(filters.getByLabel('Từ ngày')).toHaveValue('2026-12-01');
  await expect(filters.getByLabel('Đến ngày')).toHaveValue('2026-12-15');
  await expect(filters.getByLabel('Hãng vận chuyển')).toHaveValue('VIETTEL_POST');
  await filters.getByRole('button', { name: 'Xóa bộ lọc' }).click();
  await expect(evidence.getByText('240.000 ₫', { exact: true })).toBeVisible();
  await expect(filters.getByLabel('Từ ngày')).toHaveValue('');
  await expect(page).toHaveURL(new RegExp(`${options.at}$`));
  expect(requests.map((url) => url.search)).toEqual([
    '',
    '?from=2026-11-01&to=2026-11-30',
    '?from=2026-11-01&to=2026-11-30&carrier_code=VIETTEL_POST',
    '?from=2026-12-01&to=2026-12-15&carrier_code=VIETTEL_POST',
    '?from=2026-11-01&to=2026-11-30&carrier_code=VIETTEL_POST',
    '?from=2026-12-01&to=2026-12-15&carrier_code=VIETTEL_POST',
    '',
  ]);
});

test('a successful retry records the previously failed filter in history', async ({ page }) => {
  allow(page, 503);
  let firstFiltered = true;
  let failRestored = false;
  const requests = await serve(
    page,
    (url) => {
      if (url.searchParams.has('carrier_code') && firstFiltered) {
        firstFiltered = false;
        return failure(503, 'SERVICE_UNAVAILABLE');
      }
      if (failRestored && !url.search) {
        failRestored = false;
        return failure(503, 'SERVICE_UNAVAILABLE');
      }
      return reply(dashboard());
    },
    options
  );
  await expect(page.getByText('240.000 ₫', { exact: true })).toBeVisible();
  await page.getByLabel('Hãng vận chuyển').selectOption('GHN');
  await expect(page.getByTestId('state-error')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${options.at}$`));
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByText('240.000 ₫', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\?carrier_code=GHN$/);
  expect(requests.map((url) => url.search)).toEqual(['', '?carrier_code=GHN', '?carrier_code=GHN']);

  failRestored = true;
  await page.goBack();
  await expect(page.getByTestId('state-error')).toBeVisible();
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByText('240.000 ₫', { exact: true })).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(/\?carrier_code=GHN$/);
});

test('opens a filter URL with one scoped summary request and ignores unrelated query parameters', async ({
  page,
}) => {
  const requests = await serve(page, () => reply(dashboard()), {
    ...options,
    at: `${options.at}?merchant_id=other-shop&from=2026-11-01&to=2026-02-29&carrier_code=GHN`,
  });
  const filters = page.getByRole('form', { name: 'Lọc số liệu đối soát' });
  await expect(page.getByText('240.000 ₫', { exact: true })).toBeVisible();
  await expect(filters.getByLabel('Từ ngày')).toHaveValue('2026-11-01');
  await expect(filters.getByLabel('Đến ngày')).toHaveValue('');
  await expect(filters.getByLabel('Hãng vận chuyển')).toHaveValue('GHN');
  expect(requests.map((url) => url.search)).toEqual(['?from=2026-11-01&carrier_code=GHN']);
});

test('a rejected window preserves the draft and suppresses totals until it is corrected', async ({
  page,
}) => {
  allow(page, 400);
  await serve(
    page,
    (url) =>
      url.searchParams.get('from') === '2026-12-01'
        ? failure(400, 'VALIDATION_ERROR')
        : reply(dashboard()),
    options
  );
  const filters = page.getByRole('form', { name: 'Lọc số liệu đối soát' });
  const amount = page.getByText('240.000 ₫', { exact: true });
  await expect(amount).toBeVisible();
  await filters.getByLabel('Từ ngày').fill('2026-12-01');
  await filters.getByLabel('Đến ngày').fill('2026-11-30');
  await filters.getByRole('button', { name: 'Áp dụng bộ lọc' }).click();
  await expect(page.getByRole('heading', { name: 'Không áp dụng được bộ lọc' })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${options.at}$`));
  await expect(amount).toHaveCount(0);
  await expect(filters.getByLabel('Từ ngày')).toHaveValue('2026-12-01');
  await filters.getByLabel('Từ ngày').fill('2026-11-01');
  await filters.getByRole('button', { name: 'Áp dụng bộ lọc' }).click();
  await expect(amount).toBeVisible();
});

test('shows separate evidence levels and scoped counts', async ({ page }) => {
  const requests = await serve(page, () => reply(dashboard()), options);
  const evidence = page.getByRole('region', { name: 'Tiền theo mức chứng cứ' });
  await expect(evidence).toBeVisible();
  expect(requests.map((url) => url.search)).toEqual(['']);
  for (const amount of ['380.000 ₫', '240.000 ₫', '170.000 ₫', '95.000 ₫']) {
    await expect(evidence.getByText(amount, { exact: true })).toBeVisible();
  }
  await expect(evidence.getByText('885.000 ₫')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Chất lượng dữ liệu' })).toContainText('41');
  await expect(page.getByRole('row', { name: /Đã giao/ })).toContainText('48');
  await expect(page.getByRole('row', { name: /Lệch khối lượng/ })).toContainText('3');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('scoped data hides account-wide statement quality', async ({ page }) => {
  await serve(page, () => reply({ ...dashboard(), data_quality: null }), options);
  await expect(
    page.getByText('Chỉ hiển thị dữ liệu bảng kê khi bạn có quyền trên toàn cửa hàng.')
  ).toBeVisible();
  await expect(page.getByText('Khớp chính xác')).toHaveCount(0);
  await expect(page.getByText('95.000 ₫', { exact: true })).toBeVisible();
});

test('drops invalid fractional currency and retries safely', async ({ page }) => {
  let first = true;
  await serve(
    page,
    () => {
      const data = dashboard();
      if (first) data.money_levels.bank_received.amount_vnd = 95000.5;
      first = false;
      return reply(data);
    },
    options
  );
  await expect(page.getByTestId('state-error')).toBeVisible();
  await expect(page.getByText('380.000 ₫')).toHaveCount(0);
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByText('95.000 ₫')).toBeVisible();
});

test('403 shows the permission state and no data', async ({ page }) => {
  allow(page, 403);
  await serve(page, () => failure(403, 'FORBIDDEN'), options);
  const forbidden = page.getByTestId('state-forbidden');
  await expect(forbidden).toBeVisible();
  await expect(forbidden.getByText('corr-403', { exact: true })).toBeHidden();
  await forbidden.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(forbidden.getByText('corr-403', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Tiền theo mức chứng cứ' })).toHaveCount(0);
});

test('401 ends the session and displays sign-in recovery', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'UNAUTHORIZED'), options);
  const signedOut = page.getByTestId('signed-out');
  await expect(signedOut).toBeVisible();
  await expect(signedOut.getByText('corr-401', { exact: true })).toBeHidden();
  await signedOut.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(signedOut.getByText('corr-401', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Tiền theo mức chứng cứ' })).toHaveCount(0);
});

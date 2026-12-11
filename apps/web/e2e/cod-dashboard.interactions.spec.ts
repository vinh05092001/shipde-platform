import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';
import type { CodDashboard } from '@shipde/contracts';
import {
  DASHBOARD,
  DASHBOARD_APP,
  STATEMENT_NEW,
  STATEMENT_OLD,
  answer,
  dashboard,
  noBankEvidence,
} from './cod-dashboard-harness';
import {
  SECRET,
  allow,
  entry,
  failure,
  list,
  registerLedgerHarness,
  serve,
} from './cod-ledger-harness';

// FEAT-DASH-04 Slice B: the real dashboard page in Chromium with only the HTTP answers stubbed.
registerLedgerHarness(DASHBOARD_APP);
const onDashboard = { list: DASHBOARD };

let styles: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const tailwind = require('@tailwindcss/postcss');
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  const from = resolve('src/app/globals.css');
  const source = readFileSync(from, 'utf8').replace(/^@import url\([^)]*\);/m, '');
  styles = (await postcss([tailwind({ base: process.cwd() })]).process(source, { from })).css;
});

async function openReference(page: Page, id: string) {
  await expect(page.getByText(id, { exact: true })).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(page.getByText(id, { exact: true })).toBeVisible();
}

/** The default window narrowed to GHN: its MATCHED and SHORT shipments and statement NEW. */
function ghnWindow(over: Partial<CodDashboard> = {}) {
  const ghn = dashboard().carriers[0];
  const { carrier_code: _code, ...totals } = ghn;
  return dashboard({
    carrier_code: 'GHN',
    totals,
    bank: noBankEvidence(totals.shipment_count, totals.expected_cod_vnd),
    carriers: [ghn],
    states: dashboard().states.map((s) =>
      s.state === 'MATCHED' || s.state === 'SHORT'
        ? s
        : { ...s, shipment_count: 0, expected_cod_vnd: 0 }
    ),
    batch_count: 1,
    batches: [dashboard().batches[0]],
    ...over,
  });
}

test('AC-DASH-04-07: totals, states, carriers and batches with the bank leg kept apart', async ({
  page,
}) => {
  const seen = await serve(page, () => answer(dashboard({ batch_count: 150 })), onDashboard);
  // The first load sends no window; the server's default fills the date inputs.
  await expect(page.getByLabel('Giao từ ngày', { exact: true })).toHaveValue('2026-11-05');
  await expect(page.getByLabel('Đến ngày', { exact: true })).toHaveValue('2026-12-04');
  expect([...seen[0].searchParams.keys()]).toEqual([]);
  const totals = page.getByTestId('totals');
  const expected = totals.getByRole('group').filter({ hasText: 'COD dự kiến' }).first();
  await expect(expected).toContainText('4 vận đơn đã giao');
  await expect(expected).toContainText('1.050.000 đ');
  await expect(totals).toContainText('1.050.000 đ');
  await expect(totals).toContainText('450.000 đ');
  await expect(totals).toContainText('- 100.000 đ');
  const riskText = /text-\(--status-risk-text\)!/;
  await expect(totals.getByText('- 100.000 đ', { exact: true })).toHaveClass(riskText);
  await expect(
    page.getByTestId('carrier-GHN').getByText('- 100.000 đ', { exact: true })
  ).toHaveClass(riskText);
  await expect(page.getByTestId('carrier-JT').getByText('0 đ', { exact: true })).not.toHaveClass(
    riskText
  );
  await expect(totals).toContainText('1 vận đơn');
  const bank = page.getByTestId('bank');
  await expect(bank).toContainText('Chưa có chứng từ ngân hàng');
  await expect(bank).not.toContainText(/\d/);
  await expect(page.getByTestId('states')).toContainText('Nhiều bảng kê');
  await expect(page.getByTestId('states')).toContainText('400.000 đ');
  await expect(page.getByTestId('carrier-JT')).toContainText('2 vận đơn, 1 chờ báo');
  const newest = page.getByTestId(`batch-${STATEMENT_NEW}`);
  await expect(newest).toContainText('16/11/2026 – 30/11/2026');
  await expect(newest.getByText('Đã đối soát', { exact: true })).toBeVisible();
  await expect(newest).not.toContainText('RECONCILED');
  await expect(newest).toContainText('Chưa có chứng từ ngân hàng');
  await expect(page.getByTestId(`batch-${STATEMENT_OLD}`)).toContainText('380.000 đ');
  await expect(page.getByTestId('batches')).toContainText('2 bảng kê gần nhất trong 150');
  // Nothing on the screen is labelled as money received from a carrier report (DEC-009).
  await expect(page.getByText(/đã nhận:|tiền đã về:/i)).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('an empty delivery window keeps neutral carrier totals and an unevidenced bank leg', async ({
  page,
}) => {
  const totals = {
    shipment_count: 0,
    expected_cod_vnd: 0,
    carrier_reported_cod_vnd: 0,
    difference_vnd: 0,
    awaiting_report_count: 0,
  };
  await serve(
    page,
    () =>
      answer(
        dashboard({
          totals,
          states: dashboard().states.map((s) => ({ ...s, shipment_count: 0, expected_cod_vnd: 0 })),
          bank: noBankEvidence(0, 0),
          carriers: [],
          batches: [],
          batch_count: 0,
        })
      ),
    onDashboard
  );
  await expect(page.getByTestId('state-empty')).toBeVisible();
  await page.addStyleTag({ content: styles });
  await expect(
    page.getByTestId('totals').locator('[data-tone="neutral"]:not(.stat-card-chip)')
  ).toHaveCount(4);
  await expect(page.getByTestId('totals').getByText('0 đ', { exact: true })).toHaveCount(3);
  await expect(page.getByTestId('bank')).toContainText('Chưa có chứng từ ngân hàng');
  await expect(page.getByTestId('bank')).not.toContainText(/\d/);
  await page.getByRole('button', { name: 'Chọn khoảng ngày' }).click();
  await expect(page.getByLabel('Giao từ ngày', { exact: true })).toBeFocused();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('shows only evidenced bank COD in the summary and the corresponding batch', async ({
  page,
}) => {
  const data = dashboard();
  data.bank = {
    ...noBankEvidence(3, 800000),
    status: 'PARTLY_EVIDENCED',
    received_count: 1,
    received_cod_vnd: 230000,
  };
  data.bank.statuses[6] = { bank_status: 'RECEIVED', shipment_count: 1, expected_cod_vnd: 250000 };
  data.batches[0] = {
    ...data.batches[0],
    bank_status: 'PARTLY_EVIDENCED',
    bank_received_count: 1,
    bank_received_vnd: 230000,
  };
  await serve(page, () => answer(data), onDashboard);
  const bank = page.getByTestId('bank');
  await expect(bank).toContainText('230.000 đ');
  await expect(bank).toContainText('Đã đối chiếu một phần (1/4 vận đơn)');
  await expect(bank).not.toContainText('450.000 đ');
  await expect(page.getByTestId(`batch-${STATEMENT_NEW}`)).toContainText('230.000 đ');
  await expect(page.getByTestId(`batch-${STATEMENT_OLD}`)).toContainText(
    'Chưa có chứng từ ngân hàng'
  );
});

test('unknown statement states share a filter and expose only safe codes', async ({ page }) => {
  const data = dashboard();
  data.batches[0].statement_status = 'PENDING_REVIEW';
  data.batches[1].statement_status = 'Unexpected server message';
  await serve(page, () => answer(data), onDashboard);
  await page.getByRole('button', { name: 'Trạng thái khác 2' }).click();
  const newest = page.getByTestId(`batch-${STATEMENT_NEW}`);
  await expect(newest).toContainText('Trạng thái khác');
  await expect(newest.locator('small')).toHaveText('PENDING_REVIEW');
  await expect(page.getByTestId(`batch-${STATEMENT_OLD}`)).toContainText('Trạng thái khác');
  await expect(page.getByText('Unexpected server message')).toHaveCount(0);
});

for (const width of [1440, 390]) {
  test(`the dashboard fits at ${width}px and filters the returned batches by status`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const seen = await serve(page, () => answer(dashboard()), onDashboard);
    await page.addStyleTag({ content: styles });
    const recent = page.getByTestId(`batch-${STATEMENT_NEW}`);
    await expect(recent).toHaveCSS('display', width === 390 ? 'grid' : 'table-row');
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
    if (width === 1440) {
      // Count distinct visual lines of visible text, independent of the icon size or cell padding.
      const longest = await page.locator('.modern-table td').evaluateAll((cells) =>
        Math.max(
          ...cells.map((cell) => {
            const text = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
            const lines = new Set<number>();
            for (let node = text.nextNode(); node; node = text.nextNode()) {
              if (!node.textContent?.trim()) continue;
              const range = document.createRange();
              range.selectNodeContents(node);
              for (const rect of range.getClientRects())
                if (rect.width) lines.add(Math.round(rect.bottom));
            }
            return lines.size;
          })
        )
      );
      expect(longest).toBeLessThanOrEqual(2);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
    const tabs = page.getByRole('group', { name: 'Lọc bảng kê theo trạng thái' });
    await tabs.getByRole('button', { name: 'Bản nháp 1' }).click();
    await expect(recent).toHaveCount(0);
    await expect(page.getByTestId(`batch-${STATEMENT_OLD}`)).toBeVisible();
    await tabs.getByRole('button', { name: 'Tất cả 2' }).click();
    await expect(recent.getByRole('link', { name: /Xem sổ COD của GHN/ })).toBeVisible();
    expect(seen).toHaveLength(1);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
}

test('AC-DASH-04-08: applying a window and carrier sends exactly those values', async ({
  page,
}) => {
  const seen = await serve(
    page,
    (url) => {
      if (!url.searchParams.has('from'))
        return answer(url.searchParams.has('carrier_code') ? ghnWindow() : dashboard());
      const ghn = dashboard().carriers[0];
      const { carrier_code: _code, ...totals } = ghn;
      return answer(
        dashboard({
          from: '2026-11-01',
          to: '2026-11-30',
          carrier_code: 'GHN',
          totals,
          bank: noBankEvidence(totals.shipment_count, totals.expected_cod_vnd),
          carriers: [ghn],
          states: dashboard().states.map((s) =>
            s.state === 'MATCHED' || s.state === 'SHORT'
              ? s
              : { ...s, shipment_count: 0, expected_cod_vnd: 0 }
          ),
          batch_count: 1,
          batches: [dashboard().batches[0]],
        })
      );
    },
    onDashboard
  );
  await expect(page.getByTestId('totals')).toBeVisible();
  await page.getByLabel('Giao từ ngày', { exact: true }).fill('2026-11-01');
  await page.getByLabel('Đến ngày', { exact: true }).fill('2026-11-30');
  // Choosing a carrier applies at once over the applied window; the typed dates stay a draft.
  await page.getByLabel('Hãng vận chuyển', { exact: true }).selectOption('GHN');
  await expect(page.getByTestId('window')).toContainText('hãng GHN');
  expect(Object.fromEntries(seen[1].searchParams)).toEqual({ carrier_code: 'GHN' });
  await expect(page.getByLabel('Giao từ ngày', { exact: true })).toHaveValue('2026-11-01');
  await page.getByRole('button', { name: 'Xem số liệu' }).click();
  await expect(page.getByTestId('window')).toContainText('01/11/2026 đến 30/11/2026');
  await expect(page.getByTestId('window')).toContainText('hãng GHN');
  expect(Object.fromEntries(seen[2].searchParams)).toEqual({
    from: '2026-11-01',
    to: '2026-11-30',
    carrier_code: 'GHN',
  });
  const link = page.getByTestId('carrier-GHN').getByRole('link', { name: /Xem sổ COD/ });
  await expect(link).toHaveAttribute('href', '/reconciliation/cod-ledger?carrier_code=GHN');
  await expect(
    page.getByTestId(`batch-${STATEMENT_NEW}`).getByRole('link', { name: /Xem sổ COD/ })
  ).toHaveAttribute('href', '/reconciliation/cod-ledger?carrier_code=GHN');
});

test('AC-DASH-04-08: a carrier choice filters at once and Back/Forward restore it from the URL', async ({
  page,
}) => {
  const seen = await serve(
    page,
    (url) => answer(url.searchParams.get('carrier_code') === 'GHN' ? ghnWindow() : dashboard()),
    onDashboard
  );
  const shown = page.getByTestId('window');
  await expect(page.getByTestId('totals')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Xóa lọc' })).toHaveCount(0);
  await page.getByLabel('Hãng vận chuyển', { exact: true }).selectOption('GHN');
  await expect(shown).toContainText('hãng GHN');
  await expect(page).toHaveURL(/\/reconciliation\/cod-dashboard\?carrier_code=GHN$/);
  await page.goBack();
  await expect(shown).not.toContainText('hãng GHN');
  await expect(page.getByLabel('Hãng vận chuyển', { exact: true })).toHaveValue('');
  await page.goForward();
  await expect(shown).toContainText('hãng GHN');
  await expect(page.getByLabel('Hãng vận chuyển', { exact: true })).toHaveValue('GHN');
  await page.getByRole('button', { name: 'Xóa lọc' }).click();
  await expect(shown).not.toContainText('hãng GHN');
  await expect(page).toHaveURL(/\/reconciliation\/cod-dashboard$/);
  expect(seen.map((url) => url.search)).toEqual([
    '',
    '?carrier_code=GHN',
    '',
    '?carrier_code=GHN',
    '',
  ]);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('AC-DASH-04-08: a carrier choice keeps the applied window and leaves edited dates as a draft', async ({
  page,
}) => {
  const seen = await serve(
    page,
    (url) => answer(url.searchParams.has('carrier_code') ? ghnWindow() : dashboard()),
    {
      ...onDashboard,
      at: '/reconciliation/cod-dashboard?from=2026-11-05&to=2026-12-04',
    }
  );
  await expect(page.getByTestId('totals')).toBeVisible();
  await page.getByLabel('Giao từ ngày', { exact: true }).fill('2026-11-01');
  await page.getByLabel('Hãng vận chuyển', { exact: true }).selectOption('GHN');
  await expect(page.getByTestId('window')).toContainText('hãng GHN');
  await expect(page.getByTestId('window')).toContainText('05/11/2026 đến 04/12/2026');
  await expect(page.getByLabel('Giao từ ngày', { exact: true })).toHaveValue('2026-11-01');
  await expect(page.getByLabel('Đến ngày', { exact: true })).toHaveValue('2026-12-04');
  await expect(page).toHaveURL(/\?from=2026-11-05&to=2026-12-04&carrier_code=GHN$/);
  expect(seen.map((url) => url.search)).toEqual([
    '?from=2026-11-05&to=2026-12-04',
    '?from=2026-11-05&to=2026-12-04&carrier_code=GHN',
  ]);
});

test('AC-DASH-04-08: a filter answered only after a retry is still written to the URL', async ({
  page,
}) => {
  allow(page, 503);
  let ghnCalls = 0;
  await serve(
    page,
    (url) => {
      if (!url.searchParams.has('carrier_code')) return answer(dashboard());
      ghnCalls += 1;
      return ghnCalls === 1 ? failure(503, 'SERVICE_UNAVAILABLE') : answer(ghnWindow());
    },
    onDashboard
  );
  await expect(page.getByTestId('totals')).toBeVisible();
  await page.getByLabel('Hãng vận chuyển', { exact: true }).selectOption('GHN');
  await openReference(page, 'corr-503');
  await expect(page).toHaveURL(/\/reconciliation\/cod-dashboard$/);
  await page.getByRole('button', { name: /Thử lại/ }).click();
  await expect(page.getByTestId('window')).toContainText('hãng GHN');
  await expect(page).toHaveURL(/\/reconciliation\/cod-dashboard\?carrier_code=GHN$/);

  // Reload: a fresh document mounted at the address the retry wrote.
  const address = new URL(page.url());
  await page.goto(address.origin + '/');
  const reloaded = await serve(page, () => answer(ghnWindow()), {
    ...onDashboard,
    at: address.pathname + address.search,
  });
  await expect(page.getByTestId('window')).toContainText('hãng GHN');
  await expect(page.getByLabel('Hãng vận chuyển', { exact: true })).toHaveValue('GHN');
  expect(reloaded.map((url) => url.search)).toEqual(['?carrier_code=GHN']);
});

test('removing an applied date chip keeps the other date and the carrier', async ({ page }) => {
  const seen = await serve(page, () => answer(ghnWindow()), {
    ...onDashboard,
    at: '/reconciliation/cod-dashboard?from=2026-11-05&to=2026-12-04&carrier_code=GHN',
  });
  await expect(page.getByTestId('totals')).toBeVisible();
  await page.getByRole('button', { name: 'Bỏ lọc Giao từ ngày: 05/11/2026' }).click();
  await expect(page).toHaveURL(/\?to=2026-12-04&carrier_code=GHN$/);
  await expect(page.getByTestId('cod-window-chip-from')).toHaveCount(0);
  await expect(page.getByTestId('cod-window-chip-to')).toContainText('04/12/2026');
  expect(Object.fromEntries(seen[1].searchParams)).toEqual({
    to: '2026-12-04',
    carrier_code: 'GHN',
  });
});

test('AC-DASH-04-08: a dashboard URL opens with its filters and ignores invalid or unrelated ones', async ({
  page,
}) => {
  const seen = await serve(page, () => answer(ghnWindow({ from: '2026-11-01' })), {
    ...onDashboard,
    at: '/reconciliation/cod-dashboard?merchant_id=other-shop&from=2026-11-01&to=2026-02-30&carrier_code=GHN',
  });
  await expect(page.getByTestId('window')).toContainText('hãng GHN');
  await expect(page.getByLabel('Giao từ ngày', { exact: true })).toHaveValue('2026-11-01');
  await expect(page.getByLabel('Hãng vận chuyển', { exact: true })).toHaveValue('GHN');
  expect(seen.map((url) => url.search)).toEqual(['?from=2026-11-01&carrier_code=GHN']);
});

test('AC-DASH-04-08: the ledger opened from a drill-down link filters by that carrier', async ({
  page,
}) => {
  const seen = await serve(page, () => list([entry(1)]), {
    at: '/reconciliation/cod-ledger?carrier_code=VIETTEL_POST',
  });
  await expect(page.getByTestId('ledger-table')).toBeVisible();
  await expect(page.getByLabel('Hãng vận chuyển')).toHaveValue('VIETTEL_POST');
  expect(seen[0].searchParams.get('carrier_code')).toBe('VIETTEL_POST');
});

test('AC-DASH-04-08: an unknown carrier parameter opens the whole ledger', async ({ page }) => {
  const seen = await serve(page, () => list([entry(1)]), {
    at: '/reconciliation/cod-ledger?carrier_code=VTP',
  });
  await expect(page.getByTestId('ledger-table')).toBeVisible();
  expect(seen[0].searchParams.has('carrier_code')).toBe(false);
});

test('AC-DASH-04-09: 400 offers the default window and never shows server text', async ({
  page,
}) => {
  allow(page, 400);
  const seen = await serve(
    page,
    (url) =>
      url.searchParams.has('from') ? failure(400, 'VALIDATION_ERROR') : answer(dashboard()),
    onDashboard
  );
  await expect(page.getByTestId('totals')).toBeVisible();
  await page.getByLabel('Giao từ ngày', { exact: true }).fill('2026-01-01');
  await page.getByRole('button', { name: 'Xem số liệu' }).click();
  const invalid = page.getByTestId('state-validation');
  await expect(invalid).toContainText('tối đa 92 ngày');
  await openReference(page, 'corr-400');
  await expect(invalid).toContainText('corr-400');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await invalid.getByRole('button', { name: 'Dùng khoảng mặc định' }).click();
  await expect(page.getByTestId('totals')).toBeVisible();
  expect([...seen[2].searchParams.keys()]).toEqual([]);
});

test('AC-DASH-04-09: 403 is the forbidden state with the header id', async ({ page }) => {
  allow(page, 403);
  await serve(
    page,
    () => ({
      status: 403,
      headers: { 'x-correlation-id': 'corr-403-header' },
      contentType: 'application/json',
      body: `{"error":{"message":"${SECRET}"`,
    }),
    onDashboard
  );
  const forbidden = page.getByTestId('state-forbidden');
  await expect(forbidden).toContainText('chưa được cấp quyền');
  await openReference(page, 'corr-403-header');
  await expect(forbidden).toContainText('corr-403-header');
  await expect(page.getByText(SECRET)).toHaveCount(0);
});

test('AC-DASH-04-09: 401 signs out and keeps the correlation id', async ({ page }) => {
  allow(page, 401);
  await serve(page, () => failure(401, 'SESSION_INVALID'), onDashboard);
  const signedOut = page.getByTestId('signed-out');
  await openReference(page, 'corr-401');
  await expect(signedOut).toContainText('corr-401');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('shipde_session_ref'))).toBeNull();
});

test('AC-DASH-04-09: 503 and figures that disagree are retryable errors without figures', async ({
  page,
}) => {
  allow(page, 503);
  let calls = 0;
  await serve(
    page,
    () => {
      calls += 1;
      if (calls === 1) return failure(503, 'SERVICE_UNAVAILABLE');
      if (calls === 2)
        return answer(
          dashboard({ bank: { ...dashboard().bank, received_cod_vnd: 450000 } }),
          'corr-bad'
        );
      return answer(dashboard());
    },
    onDashboard
  );
  await expect(page.getByText('Chưa tải được bảng điều khiển COD')).toBeVisible();
  await openReference(page, 'corr-503');
  await page.getByRole('button', { name: /Thử lại/ }).click();
  await openReference(page, 'corr-bad');
  await expect(page.getByTestId('totals')).toHaveCount(0);
  await page.getByRole('button', { name: /Thử lại/ }).click();
  await expect(page.getByTestId('totals')).toBeVisible();
});

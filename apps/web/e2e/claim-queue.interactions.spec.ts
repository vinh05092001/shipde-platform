import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import type { ClaimQueueItem } from '@shipde/contracts';
import {
  allow,
  failure,
  ORIGIN,
  problems,
  registerLedgerHarness,
  SECRET,
  serve,
} from './cod-ledger-harness';
import { addLocationStyles } from './location-list-layout';

registerLedgerHarness(`import React from 'react';
  import { createRoot } from 'react-dom/client';
  import Page from './src/app/claims/page';
  import { AppShell } from './src/components/shell/AppShell';
  import { AuthProvider } from './src/context/AuthContext';
  window.mountLedger = () => {
    history.replaceState(null, '', '/claims');
    createRoot(document.getElementById('root')).render(
      <AuthProvider><AppShell defaultOpen><Page /></AppShell></AuthProvider>);
  };`);

const listPath = '/api/v1/claims';
const summaryPath = listPath + '/summary';
const assignee = { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', display_name: 'Nguyễn Hà' };
const grants = ['shipment:track_exceptions'];
const claim: ClaimQueueItem = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  tracking_code: 'VC-1001',
  carrier_ticket: 'YC-001',
  carrier_code: 'JT',
  claim_type: 'DAMAGED',
  status: 'ACCEPTED',
  requested_amount: 1200000,
  accepted_amount: 900000,
  assignee_display_name: null,
  evidence_count: 3,
  created_at: '2026-12-09T01:00:00Z',
  updated_at: '2026-12-10T03:00:00Z',
  deadline_at: '2026-12-12T19:00:00Z',
};
const counts = { DRAFT: 0, SUBMITTED: 0, IN_REVIEW: 0, ACCEPTED: 1, REJECTED: 0, CLOSED: 0 };
const ok = (data: unknown) => ({ json: { data, meta: { correlation_id: 'queue-read' } } });
function reply(url: URL) {
  const q = url.searchParams;
  const matches =
    (!q.has('carrier') || q.get('carrier') === claim.carrier_code) &&
    (!q.has('type') || q.get('type') === claim.claim_type) &&
    (!q.has('q') || [claim.tracking_code, claim.carrier_ticket].includes(q.get('q')));
  if (url.pathname === summaryPath)
    return ok({ by_status: { ...counts, ACCEPTED: Number(matches) }, total: Number(matches) });
  const items = matches && (!q.has('status') || q.get('status') === claim.status) ? [claim] : [];
  return ok({ items, total: items.length, page: 1, page_size: 25 });
}

async function openQueue(page: Page, answer: (url: URL) => unknown = reply, permissions = grants) {
  await page.route(ORIGIN + '/api/**', (route) => {
    throw new Error(
      'Unexpected API request ' + route.request().method() + ' ' + route.request().url()
    );
  });
  await page.route(ORIGIN + '/api/v1/exceptions/assignees', (route) => {
    expect(route.request().method()).toBe('GET');
    return route.fulfill(ok([assignee]));
  });
  return serve(
    page,
    (url, route) => {
      expect(route.request().method()).toBe('GET');
      return answer(url);
    },
    { match: /\/api\/v1\/claims(?:\/summary)?(?:\?|$)/, permissions }
  );
}

test('an undated intake draft stays visible', async ({ page }) => {
  const items = [{ ...claim, status: 'DRAFT', deadline_at: null }];
  await openQueue(page, (url) =>
    url.pathname === summaryPath
      ? ok({ by_status: { ...counts, ACCEPTED: 0, DRAFT: 1 }, total: 1 })
      : ok({ items, total: 1, page: 1, page_size: 25 })
  );
  const row = page.getByRole('row', { name: /VC-1001/ });
  await expect(row.getByText('Chưa xác định')).toBeVisible();
  await expect(row).not.toContainText('Quá hạn');
});

test('summary counts, exact searches, immediate filters and removable chips', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-10T12:00:00Z'));
  const reads = await openQueue(page);
  const overview = page.getByRole('region', { name: 'Tổng quan theo bộ lọc' });
  await expect(overview.getByRole('group', { name: 'Hồ sơ trong phạm vi: 1' })).toHaveAttribute(
    'data-tone',
    'brand'
  );
  await expect(overview.getByRole('group', { name: 'Đã gửi: 0' })).toHaveAttribute(
    'data-tone',
    'neutral'
  );
  await expect(overview.getByRole('group', { name: 'Đang xem xét: 0' })).toHaveAttribute(
    'data-tone',
    'neutral'
  );
  await expect(overview.getByRole('group', { name: 'Đã chấp nhận: 1' })).toHaveAttribute(
    'data-tone',
    'ok'
  );
  const accepted = page.getByRole('radio', { name: /Đã chấp nhận\s*1/ });
  const all = page.getByRole('radio', { name: /Tất cả\s*1/ });
  await expect(all).toBeChecked();
  const summaries = () => reads.filter((url) => url.pathname === summaryPath);
  const initial = summaries().length;
  await page.getByRole('radio', { name: /Nháp\s*0/ }).check();
  await expect(page.getByText('Không có khiếu nại phù hợp')).toBeVisible();
  await accepted.check();
  await expect(page.getByRole('table')).toBeVisible();
  expect(summaries()).toHaveLength(initial);
  const search = page.getByRole('textbox', { name: 'Tìm khiếu nại' });
  await search.fill('YC-001');
  await search.press('Tab');
  await page.getByLabel('Hãng vận chuyển', { exact: true }).selectOption('JT');
  await expect(page.getByRole('table')).toBeVisible();
  expect(summaries().at(-1)?.search).toBe('?carrier=JT');
  await search.press('Enter');
  await expect(page.getByTestId('claims-chip-q')).toContainText('YC-001');
  const advanced = page.getByRole('button', { name: 'Thêm bộ lọc' });
  await expect(advanced).toHaveAttribute('aria-expanded', 'false');
  await advanced.click();
  await expect(advanced).toHaveAttribute('aria-expanded', 'true');
  await page.getByTestId('claims-created_from').click();
  // The interaction harness has no stylesheet, so the popover sits outside the viewport; use the keyboard.
  await page.getByRole('button', { name: '7 ngày', exact: true }).press('Enter');
  await expect(page.getByTestId('claims-chip-created_from')).toContainText('04/12/2026');
  await expect(page.getByRole('table')).toBeVisible();
  const shared = {
    q: 'YC-001',
    carrier: 'JT',
    created_from: '2026-12-04',
    created_to: '2026-12-10',
  };
  expect(Object.fromEntries(summaries().at(-1)!.searchParams)).toEqual(shared);
  expect(
    Object.fromEntries(reads.filter((url) => url.pathname === listPath).at(-1)!.searchParams)
  ).toEqual({ ...shared, status: 'ACCEPTED', page: '1' });
  await page.getByRole('button', { name: /Bỏ lọc Ngày tạo/ }).click();
  await expect(page.getByRole('table')).toBeVisible();
  expect(summaries().at(-1)?.searchParams.has('created_from')).toBe(false);
  await search.fill('x'.repeat(129));
  await search.press('Enter');
  await expect(search).toHaveAttribute('aria-invalid', 'true');
  await page.getByTestId('claims-clear').click();
  await expect(all).toBeChecked();
  await expect(search).toHaveValue('');
  await expect(page.getByRole('list', { name: 'Bộ lọc đang áp dụng' })).toHaveCount(0);
  await search.fill('VC-1001');
  await page.getByRole('button', { name: 'Áp dụng mã tìm kiếm' }).click();
  await expect(page.getByTestId('claims-chip-q')).toContainText('VC-1001');
  await expect(page.getByRole('row').filter({ hasText: 'VC-1001' })).toBeVisible();
  expect(Object.fromEntries(summaries().at(-1)!.searchParams)).toEqual({ q: 'VC-1001' });
  await page.getByRole('combobox', { name: 'Loại khiếu nại' }).selectOption('DAMAGED');
  await expect(page.getByTestId('claims-chip-type')).toContainText('Hư hỏng');
  await expect(page.getByRole('table')).toBeVisible();
  expect(Object.fromEntries(summaries().at(-1)!.searchParams)).toEqual({
    q: 'VC-1001',
    type: 'DAMAGED',
  });
  const beforeSort = summaries().length;
  await page.getByRole('combobox', { name: 'Sắp xếp' }).selectOption('carrier_deadline:asc');
  await expect(page.getByRole('table')).toBeVisible();
  expect(
    Object.fromEntries(reads.filter((url) => url.pathname === listPath).at(-1)!.searchParams)
  ).toEqual({ q: 'VC-1001', type: 'DAMAGED', sort: 'carrier_deadline:asc', page: '1' });
  expect(summaries()).toHaveLength(beforeSort);
  await page.getByRole('button', { name: 'Thêm bộ lọc' }).click();
  const owner = page.getByRole('combobox', { name: 'Người phụ trách' });
  await expect(owner).toBeEnabled();
  await owner.selectOption(assignee.id);
  const ownerChip = page.getByTestId('claims-chip-assignee_id');
  await expect(ownerChip).toContainText(assignee.display_name);
  await expect(ownerChip).not.toContainText(assignee.id);
  await expect(page.getByRole('table')).toBeVisible();
  expect(Object.fromEntries(summaries().at(-1)!.searchParams)).toEqual({
    q: 'VC-1001',
    type: 'DAMAGED',
    assignee_id: assignee.id,
  });
  expect(
    Object.fromEntries(reads.filter((url) => url.pathname === listPath).at(-1)!.searchParams)
  ).toEqual({
    q: 'VC-1001',
    type: 'DAMAGED',
    assignee_id: assignee.id,
    sort: 'carrier_deadline:asc',
    page: '1',
  });
});

test('desktop table and 390px cards show separate VND, local date and a keyboard-accessible detail action', async ({
  page,
}) => {
  await addLocationStyles(page);
  await openQueue(page, reply, [...grants, 'claim:verify_submit']);
  const row = page.getByRole('row').filter({ hasText: claim.tracking_code });
  const action = row.getByRole('button', { name: 'Xem hồ sơ VC-1001' });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.getByRole('heading', { level: 1, name: 'Hàng đợi khiếu nại' })).toBeVisible();
    await expect(page.getByRole('main')).toHaveCSS('padding-left', width === 390 ? '16px' : '24px');
    await expect(row).toHaveCSS('display', width === 390 ? 'grid' : 'table-row');
    for (const label of [
      'Hư hỏng',
      'J&T Express',
      '13/12/2026',
      'Đã chấp nhận',
      'Chưa phân công',
      '3 tệp',
    ])
      await expect(row.getByText(label, { exact: true })).toBeVisible();
    await expect(row.getByRole('cell', { name: /1\.200\.000 ₫$/ })).toHaveCSS(
      'text-align',
      'right'
    );
    await expect(row.getByRole('cell', { name: /900\.000 ₫$/ })).toHaveCSS('text-align', 'right');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
    await expect(row.getByRole('button')).toHaveCount(1);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await action.focus();
    await action.press('Enter');
    const sheet = page.getByRole('dialog', { name: 'Hồ sơ khiếu nại' });
    await expect(sheet).toContainText('Chưa phân công');
    await expect(sheet.getByRole('heading', { name: 'VC-1001' })).toBeVisible();
    await expect(sheet.getByText('1.200.000 ₫', { exact: true })).toBeVisible();
    await expect(sheet.getByText('900.000 ₫', { exact: true })).toBeVisible();
    await expect(sheet.getByRole('note')).toContainText('không phải là số tiền đã thu hồi');
    await expect(sheet.getByRole('link', { name: 'Mở chi tiết khiếu nại' })).toHaveAttribute(
      'href',
      '/claims/cases/' + claim.id
    );
    await expect(sheet).not.toContainText(claim.id);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(action).toBeFocused();
  }
});

test('a UUID-shaped carrier reference stays in the technical disclosure', async ({ page }) => {
  const ref = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  await openQueue(page, (url) =>
    url.pathname === summaryPath
      ? reply(url)
      : ok({ items: [{ ...claim, carrier_ticket: ref }], total: 1, page: 1, page_size: 25 })
  );
  const row = page.getByRole('row').filter({ hasText: claim.tracking_code });
  await expect(row).not.toContainText(ref);
  await row.getByRole('button', { name: 'Xem hồ sơ VC-1001' }).click();
  const sheet = page.getByRole('dialog');
  const code = sheet.getByText(ref, { exact: true });
  await expect(code).toBeHidden();
  await sheet.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(code).toBeVisible();
  await expect(sheet).not.toContainText(claim.id);
  await expect(sheet.getByRole('link')).toHaveCount(0);
});

test('only open claims show the deadline urgency label', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-12T20:00:00Z'));
  const openClaim = {
    ...claim,
    id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    tracking_code: 'VC-1002',
    status: 'SUBMITTED',
  };
  await openQueue(page, (url) =>
    url.pathname === summaryPath
      ? ok({ by_status: { ...counts, SUBMITTED: 1 }, total: 2 })
      : ok({ items: [claim, openClaim], total: 2, page: 1, page_size: 25 })
  );
  const table = page.getByRole('table', { name: 'Hồ sơ khiếu nại' });
  await expect(table.getByRole('row').filter({ hasText: 'VC-1002' })).toContainText('Quá hạn');
  await expect(table.getByRole('row').filter({ hasText: 'VC-1001' })).not.toContainText('Quá hạn');
});

test('loading, private error detail, retry and first-use empty state', async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>((done) => {
    release = done;
  });
  let failed = false;
  allow(page, 503);
  await openQueue(page, async (url) => {
    if (url.pathname === summaryPath && !failed) {
      await pending;
      failed = true;
      return failure(503, 'UNAVAILABLE');
    }
    return url.pathname === summaryPath
      ? ok({ total: 0, by_status: { ...counts, ACCEPTED: 0 } })
      : ok({ total: 0, items: [], page: 1, page_size: 25 });
  });
  await expect(page.getByText('Đang tải khiếu nại…')).toBeVisible();
  release();
  await expect(page.getByRole('alert')).toContainText('Chưa tải được danh sách khiếu nại');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await expect(page.getByText('corr-503')).toBeHidden();
  await page.getByText('Chi tiết kỹ thuật').click();
  await expect(page.getByText('corr-503')).toBeVisible();
  await page.getByRole('button', { name: 'Thử tải lại' }).click();
  await expect(page.getByRole('heading', { name: 'Chưa có khiếu nại' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Phân trang khiếu nại' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Tải lại danh sách' })).toBeVisible();
});

test('a forbidden summary hides list data and filters', async ({ page }) => {
  allow(page, 403);
  await openQueue(page, (url) =>
    url.pathname === summaryPath ? failure(403, 'FORBIDDEN') : reply(url)
  );
  await expect(page.getByText('Bạn chưa có quyền xem danh sách khiếu nại')).toBeVisible();
  await expect(page.getByRole('form', { name: 'Lọc khiếu nại' })).toHaveCount(0);
  await expect(page.getByText(claim.tracking_code)).toHaveCount(0);
  await expect(page.getByText(SECRET)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Về trang chính' })).toHaveAttribute('href', '/');
});

test('pagination preserves summary counts and a filter returns to page one', async ({ page }) => {
  const records = Array.from({ length: 26 }, (_, n) => ({
    ...claim,
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-' + String(n).padStart(12, '0'),
    tracking_code: 'VD-' + (n + 1),
  }));
  const reads = await openQueue(page, (url) => {
    if (url.pathname === summaryPath)
      return ok({ total: 26, by_status: { ...counts, ACCEPTED: 26 } });
    const index = Number(url.searchParams.get('page'));
    return ok({
      page: index,
      page_size: 25,
      total: 26,
      items: records.slice((index - 1) * 25, index * 25),
    });
  });
  const pager = page.getByRole('navigation', { name: 'Phân trang khiếu nại' });
  await expect(pager).toContainText('1–25 / 26');
  await expect(pager.getByRole('button', { name: 'Trang trước' })).toBeDisabled();
  await pager.getByRole('button', { name: 'Trang sau' }).click();
  await expect(pager).toContainText('26–26 / 26');
  await expect(page.getByRole('row').filter({ hasText: 'VD-26' })).toBeVisible();
  await expect(pager.getByRole('button', { name: 'Trang sau' })).toBeDisabled();
  await page.getByRole('radio', { name: /Đã chấp nhận\s*26/ }).check();
  await expect(pager).toContainText('1–25 / 26');
  expect(reads.filter((url) => url.pathname === summaryPath)).toHaveLength(1);
});

test('an expired session leaves the queue and offers sign-in', async ({ page }) => {
  allow(page, 401);
  // The 401 unmounts the queue and aborts its two in-flight GETs.
  problems.get(page)!.aborts = true;
  page.on('requestfailed', (request) => {
    expect([listPath, summaryPath]).toContain(new URL(request.url()).pathname);
  });
  await openQueue(page, (url) =>
    url.pathname === listPath ? failure(401, 'SESSION_INVALID') : reply(url)
  );
  await expect(page.getByTestId('signed-out')).toBeVisible();
  await expect(page.getByText(claim.tracking_code)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('shipde_session_ref'))).toBeNull();
});

test('the tracking grant opens read-only details and a shop change clears them', async ({
  page,
}) => {
  await openQueue(page);
  const nav = page.getByRole('navigation', { name: 'Điều hướng chính' });
  await expect(nav.getByRole('link', { name: 'Danh sách khiếu nại' })).toHaveAttribute(
    'aria-current',
    'page'
  );
  await page.getByRole('button', { name: 'Xem hồ sơ VC-1001' }).click();
  await expect(page.getByRole('dialog')).toContainText('YC-001');
  await expect(page.getByRole('dialog').getByRole('link')).toHaveCount(0);
  await page.evaluate(() => {
    const key = 'shipde_merchant';
    const oldValue = localStorage.getItem(key);
    const newValue = JSON.stringify({ id: 'another-shop' });
    localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue }));
  });
  await expect(page.getByText('Phiên đăng nhập đã thay đổi')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText(claim.tracking_code)).toHaveCount(0);
});

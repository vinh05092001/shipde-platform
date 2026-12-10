import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page } from '@playwright/test';
import {
  SECRET,
  allow,
  failure,
  item,
  list,
  registerWorkboxHarness,
  serve,
  summary,
} from './exception-workbox-fixtures';

// FEAT-EXC-02 Slice B4: summary cards, status tabs with counts, waybill search, chips and empty
// states on /exceptions over stubbed /me, /roles, /exceptions and /exceptions/summary answers.
registerWorkboxHarness();

const search = (page: Page) => page.getByRole('textbox', { name: 'Tìm mã vận đơn' });
const tab = (page: Page, name: RegExp) => page.getByRole('tab', { name });

test('cards show the counts and apply their filter; a second press removes it', async ({
  page,
}) => {
  const summaries: URL[] = [];
  const seen = await serve(page, {
    summarySeen: summaries,
    list: (url) =>
      list(url.searchParams.get('assigned_to') === 'UNASSIGNED' ? [item(2)] : [item(1)]),
  });
  await expect(page.getByTestId('summary-value-overdue')).toHaveText('4');
  await expect(page.getByTestId('summary-value-due-soon')).toHaveText('3');
  await expect(page.getByTestId('summary-value-unassigned')).toHaveText('6');
  await expect(page.getByTestId('summary-value-cod')).toHaveText('18.450.000 ₫');
  expect(summaries[0].search).toBe('');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  // A card on another tab returns to "Cần xử lý" (the cards count open cases).
  await tab(page, /^Hoàn hàng/).click();
  await expect.poll(() => seen.at(-1)?.searchParams.get('status_group')).toBe('RETURNS');
  const unassigned = page.getByTestId('summary-card-unassigned');
  await unassigned.click();
  await expect
    .poll(() => seen.at(-1)?.searchParams.toString())
    .toBe('page=1&page_size=50&assigned_to=UNASSIGNED');
  await expect(unassigned).toHaveAttribute('aria-pressed', 'true');
  await expect(tab(page, /^Cần xử lý/)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId(`exception-row-${item(2).id}`)).toBeVisible();
  await expect.poll(() => summaries.at(-1)?.search).toBe('?assigned_to=UNASSIGNED');
  await unassigned.click();
  await expect.poll(() => seen.at(-1)?.searchParams.toString()).toBe('page=1&page_size=50');
  await expect(unassigned).toHaveAttribute('aria-pressed', 'false');

  await page.getByTestId('summary-card-cod').click();
  await expect.poll(() => seen.at(-1)?.searchParams.get('cod_min')).toBe('1');
  await expect(page.getByTestId('exception-filter-chip-cod_min')).toHaveText('COD từ (₫): 1');
});

test('tabs send the tab group with counts, keep the filters and move with the arrow keys', async ({
  page,
}) => {
  const otherCarrier = item(2, { carrier_code: 'GHTK', tracking_code: 'GHTK000000002' });
  const otherCarrierRow = page.getByTestId(`exception-row-${otherCarrier.id}`);
  const seen = await serve(page, {
    list: (url) => {
      const group = url.searchParams.get('status_group');
      if (group === 'WAITING_REATTEMPT') return list([item(3, { status: 'WAITING_REATTEMPT' })]);
      if (group === 'RESCUED') return list([item(5, { status: 'RESCUED' })]);
      const rows = [item(1), otherCarrier];
      if (group === 'ALL') rows.unshift(item(4, { status: 'UNRESOLVED' }));
      const carrier = url.searchParams.get('carrier_code');
      return list(rows.filter((row) => !carrier || row.carrier_code === carrier));
    },
  });
  const tabs = page.getByRole('tablist', { name: 'Trạng thái xử lý' });
  await expect(tabs.getByRole('tab')).toHaveText([
    'Cần xử lý12',
    'Chờ giao lại3',
    'Đã cứu5',
    'Hoàn hàng2',
    'Tất cả21',
  ]);
  await expect(tab(page, /^Cần xử lý/)).toHaveAttribute('aria-selected', 'true');
  await expect(otherCarrierRow).toBeVisible();
  expect(seen[0].searchParams.toString()).toBe('page=1&page_size=50');

  await page.getByLabel('Hãng vận chuyển', { exact: true }).selectOption('GHN');
  await expect(otherCarrierRow).toHaveCount(0);
  await expect(page.getByTestId(`exception-row-${item(1).id}`)).toBeVisible();
  await tab(page, /^Chờ giao lại/).click();
  await expect
    .poll(() => seen.at(-1)?.searchParams.toString())
    .toBe('page=1&page_size=50&status_group=WAITING_REATTEMPT&carrier_code=GHN');
  await expect(page.getByTestId(`exception-row-${item(3).id}`)).toContainText('Chờ giao lại');
  await expect(page).toHaveURL(/\/exceptions\?carrier_code=GHN&status_group=WAITING_REATTEMPT$/);

  await tab(page, /^Chờ giao lại/).press('ArrowRight');
  await expect(tab(page, /^Đã cứu/)).toBeFocused();
  await expect.poll(() => seen.at(-1)?.searchParams.get('status_group')).toBe('RESCUED');
  await expect(page.getByTestId(`exception-row-${item(5).id}`)).toContainText('Đã cứu đơn');
  await tab(page, /^Đã cứu/).press('ArrowLeft');
  await expect(page.getByTestId(`exception-row-${item(3).id}`)).toContainText('Chờ giao lại');
  await tab(page, /^Chờ giao lại/).press('ArrowLeft');
  await expect(tab(page, /^Cần xử lý/)).toBeFocused();
  await expect
    .poll(() => seen.at(-1)?.searchParams.toString())
    .toBe('page=1&page_size=50&carrier_code=GHN');
  await expect(page.getByTestId(`exception-row-${item(1).id}`)).toBeVisible();
  // "Xóa lọc" clears the filters but keeps the tab.
  await tab(page, /^Tất cả/).click();
  await expect(page.getByTestId(`exception-row-${item(4).id}`)).toContainText('Không xử lý được');
  await page.getByRole('button', { name: 'Xóa lọc', exact: true }).click();
  await expect
    .poll(() => seen.at(-1)?.searchParams.toString())
    .toBe('page=1&page_size=50&status_group=ALL');
  await expect(otherCarrierRow).toBeVisible();
  await page.goBack();
  await expect(tab(page, /^Tất cả/)).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByLabel('Hãng vận chuyển', { exact: true })).toHaveValue('GHN');
  await expect
    .poll(() => seen.at(-1)?.searchParams.toString())
    .toBe('page=1&page_size=50&status_group=ALL&carrier_code=GHN');
  await expect(otherCarrierRow).toHaveCount(0);
  await expect(page.getByTestId(`exception-row-${item(4).id}`)).toContainText('Không xử lý được');
});

test('waybill search waits for 3 characters, refuses wildcards and applies on Enter or leaving the box', async ({
  page,
}) => {
  const seen = await serve(page, {
    list: (url) => {
      const q = url.searchParams.get('q');
      if (q === 'GHN000000001') return list([item(1)]);
      if (q) return list([]);
      return list([item(1), item(2)]);
    },
  });
  await expect(page.getByTestId(`exception-row-${item(2).id}`)).toBeVisible();
  const sent = seen.length;
  await search(page).fill('gh');
  await search(page).press('Enter');
  await expect(page.getByText('Nhập ít nhất 3 ký tự của mã vận đơn.')).toBeVisible();
  await search(page).fill('GHN_1');
  await search(page).press('Enter');
  await expect(search(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(search(page)).toHaveAccessibleDescription(
    'Chỉ dùng chữ, số, dấu chấm hoặc gạch ngang, tối đa 64 ký tự.'
  );
  await page.waitForTimeout(600);
  expect(seen).toHaveLength(sent);

  await search(page).fill(' ghn 000 000 001 ');
  // Leaving the box applies it, like Enter.
  await search(page).blur();
  await expect
    .poll(() => seen.at(-1)?.searchParams.toString())
    .toBe('page=1&page_size=50&q=GHN000000001');
  await expect(page.getByTestId(`exception-row-${item(2).id}`)).toHaveCount(0);
  await expect(page.getByTestId('exception-filter-chip-q')).toHaveText(
    'Tìm mã vận đơn: GHN000000001'
  );
  await expect(page).toHaveURL(/\/exceptions\?q=GHN000000001$/);

  await search(page).fill('VTP123');
  await search(page).press('Enter');
  await expect.poll(() => seen.at(-1)?.searchParams.get('q')).toBe('VTP123');
  const empty = page.getByTestId('state-empty');
  await expect(empty).toContainText('Không có ngoại lệ nào khớp bộ lọc');
  await expect(empty).toContainText('kiểm tra lại mã vận đơn');
  await page.getByRole('button', { name: 'Bỏ lọc Tìm mã vận đơn: VTP123' }).click();
  await expect.poll(() => seen.at(-1)?.searchParams.toString()).toBe('page=1&page_size=50');
  await expect(search(page)).toHaveValue('');
});

test('an empty tab explains itself, offers the open cases and shows no paging', async ({
  page,
}) => {
  const seen = await serve(page, {
    list: (url) => list(url.searchParams.get('status_group') === 'RESCUED' ? [] : [item(1)]),
  });
  await expect(page.getByTestId(`exception-row-${item(1).id}`)).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Phân trang' })).toHaveCount(0);
  await tab(page, /^Đã cứu/).click();
  const empty = page.getByTestId('state-empty');
  await expect(empty).toContainText('Chưa có đơn nào được cứu');
  await expect(empty).toContainText('Đơn giao thành công sau khi xử lý sự cố sẽ hiện ở đây.');
  await expect(page.getByRole('navigation', { name: 'Phân trang' })).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await empty.getByRole('button', { name: 'Xem cần xử lý' }).click();
  await expect(tab(page, /^Cần xử lý/)).toHaveAttribute('aria-selected', 'true');
  expect(seen.at(-1)?.searchParams.toString()).toBe('page=1&page_size=50');
});

test('an unreadable summary leaves the list usable; a summary 403 locks the screen', async ({
  page,
}) => {
  allow(page, 503, 403);
  let calls = 0;
  await serve(page, {
    summary: () => {
      calls += 1;
      if (calls === 1) return failure(503, 'SERVICE_UNAVAILABLE');
      if (calls === 2) return summary({ unassigned: -1 });
      return failure(403, 'FORBIDDEN');
    },
    list: () => list([item(1)]),
  });
  await expect(page.getByTestId(`exception-row-${item(1).id}`)).toBeVisible();
  await expect(page.getByTestId('summary-unavailable')).toBeVisible();
  await expect(page.getByTestId('summary-value-overdue')).toHaveText('—');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  // An off-contract count is never shown either.
  await page.getByLabel('Loại ngoại lệ', { exact: true }).selectOption('DELIVERY_FAIL');
  await expect(page.getByTestId('summary-unavailable')).toBeVisible();
  await expect(page.getByTestId('exception-tab-count-NEEDS_ACTION')).toHaveText('—');
  await page.getByLabel('Loại ngoại lệ', { exact: true }).selectOption('PICKUP_DELAY');
  await expect(page.getByTestId('state-forbidden')).toContainText('corr-403');
  await expect(page.getByTestId('exception-summary')).toHaveCount(0);
});

test.describe('390px', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('cases are cards with urgency, COD and actions; nothing scrolls sideways', async ({
    page,
  }) => {
    await serve(page, {
      list: () =>
        list([
          item(1),
          item(2, {
            due_state: 'DUE_SOON',
            deadline_at: '2026-12-03T05:30:00.000Z',
            assigned_to: '22222222-2222-4222-8222-222222222222',
          }),
        ]),
    });
    const card = page.getByTestId(`exception-card-${item(1).id}`);
    await expect(card).toBeVisible();
    await expect(page.getByTestId('exception-table')).toBeHidden();
    await expect(card).toContainText('Quá hạn');
    await expect(card).toContainText('Quá hạn 1 giờ');
    await expect(card).toContainText('GHN000000001');
    await expect(card).toContainText('1.250.000 ₫');
    await expect(card).toContainText('Chưa có người xử lý');
    await expect(page.getByTestId(`exception-card-${item(2).id}`)).toContainText('Còn 2 giờ');
    await expect(card.getByRole('link', { name: 'Phân công GHN000000001' })).toBeVisible();
    await expect(page.getByTestId('summary-card-overdue')).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Phân trang' })).toHaveCount(0);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(overflow).toBe(0);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.getByRole('button', { name: /^Thêm bộ lọc/ }).click();
    await expect(page.getByRole('textbox', { name: 'COD từ (₫)', exact: true })).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth
      )
    ).toBe(0);
  });
});

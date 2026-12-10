import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import {
  buildBundle,
  failure,
  listed,
  openPage,
  row,
  SERVER_TEXT,
  TOKEN,
  type Harness,
} from './missing-statements-harness';

// FEAT-MIS-01 Slice B (AC-MIS-01-12, D14–D18). Stubbed transport: proves how the SCR-AUD-01 six
// missing states screen uses the A2 contract. Every action waits for the previous answer to render.
let script: string;
test.beforeAll(async () => {
  script = await buildBundle();
});

let h: Harness;
test.beforeEach(() => {
  h = { answers: [], pages: [], problems: [] };
});
test.afterEach(async ({ page }) => {
  expect(h.problems).toEqual([]);
  await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
});

const count = (page: Page, state: string) => page.getByTestId(`missing-count-${state}`);

test('AC-MIS-01-12: open reads page 1 once and shows six counts, the alert and the rows', async ({
  page,
}) => {
  h.answers = [
    listed([row(1), row(2), row(3, 'NOT_ELIGIBLE'), row(4, 'DATA_INCOMPLETE')], 1, true),
    listed([row(2), row(5, 'BATCH_CLOSED_WAITING_TRANSFER')], 2, false),
  ];
  await openPage(page, script, h);
  await expect(page.getByTestId('missing-row')).toHaveCount(4);
  expect(h.pages).toEqual(['1']);
  await expect(count(page, 'OVERDUE_MISSING_COD_SUSPECTED')).toContainText('2');
  await expect(count(page, 'NOT_ELIGIBLE')).toContainText('1');
  await expect(count(page, 'DATA_INCOMPLETE')).toContainText('1');
  await expect(count(page, 'VALID_EXCLUSION')).toContainText('0');
  await expect(page.getByTestId('missing-overdue-alert')).toContainText('2 vận đơn');
  await expect(page.getByTestId('missing-loaded')).toContainText('số đếm chưa đủ');
  await expect(page.getByTestId('missing-table')).toContainText('Chưa có thời điểm giao hàng');
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  // Load more appends page 2, counts the repeated waybill once and completes the counts.
  await page.getByTestId('missing-more').click();
  await expect(page.getByTestId('missing-row')).toHaveCount(5);
  expect(h.pages).toEqual(['1', '2']);
  await expect(count(page, 'OVERDUE_MISSING_COD_SUSPECTED')).toContainText('2');
  await expect(count(page, 'BATCH_CLOSED_WAITING_TRANSFER')).toContainText('1');
  await expect(page.getByTestId('missing-loaded')).toContainText('toàn bộ 5 vận đơn');
  await expect(page.getByTestId('missing-more')).toHaveCount(0);
});

test('AC-MIS-01-12: an empty list says so, with no alert', async ({ page }) => {
  h.answers = [listed([])];
  await openPage(page, script, h);
  await expect(page.getByTestId('missing-empty')).toBeVisible();
  await expect(page.getByTestId('missing-empty')).toHaveAttribute('data-kind', 'all-clear');
  await expect(count(page, 'OVERDUE_MISSING_COD_SUSPECTED')).toHaveAttribute(
    'data-tone',
    'neutral'
  );
  await expect(page.getByTestId('missing-overdue-alert')).toHaveCount(0);
  await expect(count(page, 'OVERDUE_MISSING_COD_SUSPECTED')).toContainText('0');
});

test('AC-MIS-01-12: a failed load more keeps the rows and retries only that page', async ({
  page,
}) => {
  h.answers = [
    listed([row(1)], 1, true),
    failure(503, 'SERVICE_UNAVAILABLE'),
    listed([row(2, 'NOT_ELIGIBLE')], 2, false),
  ];
  await openPage(page, script, h);
  await page.getByTestId('missing-more').click();
  const busy = page.getByTestId('missing-error-busy');
  await expect(busy).toContainText('corr-503');
  await expect(page.getByTestId('missing-row')).toHaveCount(1);
  await busy.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('missing-row')).toHaveCount(2);
  expect(h.pages).toEqual(['1', '2', '2']);
});

test('AC-MIS-01-12: no answer or an off-contract body is unknown; retry reads page 1 again', async ({
  page,
}) => {
  h.answers = ['drop', { ...listed([row(1)], 2), offContract: true }, listed([row(1)])];
  await openPage(page, script, h);
  const unknown = page.getByTestId('missing-error-unknown');
  await expect(unknown).toBeVisible();
  await unknown.getByRole('button', { name: 'Thử lại' }).click();
  await expect(unknown).toContainText('corr-p2');
  await expect(page.getByTestId('missing-row')).toHaveCount(0);
  await unknown.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('missing-row')).toHaveCount(1);
  expect(h.pages).toEqual(['1', '1', '1']);
});

test('AC-MIS-01-12: 403 is a dedicated forbidden state', async ({ page }) => {
  h.answers = [failure(403, 'FORBIDDEN')];
  await openPage(page, script, h);
  const forbidden = page.getByTestId('state-forbidden');
  await expect(forbidden).toContainText('corr-403');
  await expect(forbidden.getByText('corr-403')).toBeHidden();
  await forbidden.getByText('Chi tiết kỹ thuật').click();
  await expect(forbidden.getByText('corr-403')).toBeVisible();
  await expect(page.getByTestId('missing-row')).toHaveCount(0);
});

test('AC-MIS-01-12: tile and tab filters share loaded counts, and search commits on Enter', async ({
  page,
}) => {
  h.answers = [
    listed([row(1), row(2, 'DATA_INCOMPLETE')], 1, true),
    listed([row(1), row(3)], 2, false),
  ];
  await openPage(page, script, h);
  const overdue = count(page, 'OVERDUE_MISSING_COD_SUSPECTED');
  await expect(overdue).toHaveAttribute('data-tone', 'risk');
  await expect(count(page, 'DATA_INCOMPLETE')).toHaveAttribute('data-tone', 'warn');
  await overdue.click();
  const overdueTab = page.getByRole('radio', { name: /Quá hạn, nghi thiếu COD/ });
  await expect(overdueTab).toBeChecked();
  await expect(page.getByTestId('missing-row')).toHaveCount(1);
  await page.getByTestId('missing-more').click();
  await expect(page.getByTestId('missing-row')).toHaveCount(2);
  const search = page.getByRole('textbox', { name: 'Tìm mã vận đơn' });
  await search.fill('ghn3');
  await search.press('Tab');
  await expect(page.getByTestId('missing-row')).toHaveCount(2);
  await search.press('Enter');
  await expect(page.getByTestId('missing-row')).toHaveCount(1);
  await expect(page.getByTestId('missing-row')).toContainText('GHN3');
  await page.getByRole('radio', { name: /Thiếu dữ liệu để xác định/ }).check();
  await expect(page.getByTestId('missing-filtered')).toBeVisible();
  await expect(overdue).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Xóa lọc', exact: true }).first().click();
  await expect(page.getByTestId('missing-row')).toHaveCount(3);
  expect(h.pages).toEqual(['1', '2']);
});

test('AC-MIS-01-12: at 390px each waybill stacks its status, milestones, policy and history action', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const waybill = row(1);
  h.answers = [listed([waybill])];
  await openPage(page, script, h);
  const item = page.getByTestId('missing-row');
  await expect(item).toHaveCSS('display', 'grid');
  await expect(item.getByText('Quá hạn, nghi thiếu COD')).toBeVisible();
  await expect(item).toContainText('03/11/2026');
  await expect(item).toContainText('06/11/2026');
  await expect(item).toContainText('12/11/2026');
  await expect(item.getByText(waybill.policy_version_id!)).toBeVisible();
  await expect(item.getByRole('button', { name: 'Xem lịch sử vận đơn GHN1' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('AC-MIS-01-12: a 401 for the stored session signs out', async ({ page }) => {
  h.answers = [failure(401, 'SESSION_INVALID')];
  await openPage(page, script, h);
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('AC-MIS-01-12: a 401 for a session another tab replaced keeps the newer sign-in', async ({
  page,
}) => {
  let release!: () => void;
  const held = new Promise<void>((done) => (release = done));
  const expired = failure(401, 'SESSION_INVALID');
  h.answers = [
    async (route) => {
      await held;
      await route.fulfill({
        status: expired.status,
        contentType: 'application/json',
        body: JSON.stringify(expired.json),
      });
    },
  ];
  await openPage(page, script, h);
  await expect.poll(() => h.pages.length).toBe(1);
  await page.evaluate(() => localStorage.setItem('shipde_token', 'newer-session'));
  release();
  await expect(page.getByTestId('missing-error-expired')).toContainText('Tải lại trang');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-session');
  expect(TOKEN).not.toBe('newer-session');
});

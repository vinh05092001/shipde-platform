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
  await expect(page.getByTestId('missing-row')).toHaveCount(0);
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

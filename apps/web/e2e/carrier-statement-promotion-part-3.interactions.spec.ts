import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import {
  ACCOUNT,
  blockedIssuesPage1,
  blockedReport,
  ok,
} from '../src/tests/carrier-statement-validation-fixture';
import {
  IMPORT_1,
  IMPORT_2,
  makeImportPayload,
  makeSummaryPayload,
  errorReply,
} from './carrier-statement-promotion-fixtures';
import {
  openPage,
  uploadRegion,
  historyRegion,
  submitUpload,
  h,
  registerStatementHarness,
} from './carrier-statement-promotion-harness';

registerStatementHarness();

test('AC-IMP-04-26: StatementResult batches and row issues stay readable at 390px mobile and 1440px desktop without overlapping amounts or headers', async ({
  page,
}) => {
  h.uploads = [
    {
      status: 201,
      json: {
        data: makeImportPayload('BLOCKED'),
        meta: { correlation_id: 'corr-responsive-blocked' },
      },
    },
  ];
  h.validations = [{ status: 200, json: ok(blockedReport(), 'corr-val-responsive') }];
  h.issuePages = [{ status: 200, json: ok(blockedIssuesPage1(), 'corr-iss-responsive') }];

  await page.setViewportSize({ width: 390, height: 844 });
  await openPage(page, h);
  await submitUpload(page, 'bang-ke-responsive.csv');

  const result = page.getByTestId('statement-result');
  await expect(result).toBeVisible();
  const reference = result.getByText('corr-responsive-blocked', { exact: true });
  await expect(reference).toBeHidden();
  await result.getByText('Chi tiết kỹ thuật').click();
  await expect(reference).toBeVisible();
  await expect(
    uploadRegion(page).getByText('bang-ke-responsive.csv', { exact: true })
  ).toBeVisible();

  // Mobile 390px: stacked cards replace the wide tables with unambiguous VND labels and zero overflow.
  const mobileBatches = result.getByTestId('statement-batches-mobile');
  const mobileIssues = result.getByTestId('statement-issues-mobile');
  await expect(mobileBatches).toBeVisible();
  await expect(result.getByTestId('statement-batches-table')).toBeHidden();
  await expect(mobileBatches.getByTestId('statement-batch-card')).toHaveCount(2);
  await expect(mobileBatches).toContainText('LOT-01');
  await expect(mobileBatches).toContainText('COD cộng dòng');
  await expect(mobileBatches).toContainText('1.500.000 ₫');
  await expect(mobileBatches).toContainText('COD hãng khai');
  await expect(mobileBatches).toContainText('1.400.000 ₫');
  await expect(mobileBatches).toContainText('Phí cộng dòng');
  await expect(mobileBatches).toContainText('45.000 ₫');
  await expect(mobileBatches).toContainText('Phí hãng khai');

  await expect(mobileIssues).toBeVisible();
  await expect(result.getByTestId('statement-issues-table')).toBeHidden();
  await expect(mobileIssues.getByTestId('statement-issue-card')).toHaveCount(1);
  await expect(mobileIssues).toContainText('Dòng');
  await expect(mobileIssues).toContainText('Cột');
  await expect(mobileIssues).toContainText('Tiền thu hộ (COD)');
  await expect(mobileIssues).not.toContainText('cod_vnd');
  await expect(mobileIssues).toContainText('Số tiền không phải số nguyên VND hợp lệ');
  await expect(mobileIssues).toContainText('Chặn');

  const mobileLayout = await page.evaluate(() => {
    const overflowX = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const dlOverlaps: string[] = [];
    for (const sel of [
      '[data-testid="statement-batch-card"]',
      '[data-testid="statement-issue-card"]',
    ]) {
      for (const card of document.querySelectorAll(sel)) {
        const cardRect = card.getBoundingClientRect();
        let prevBottom = -Infinity;
        for (const row of card.querySelectorAll('dl > div')) {
          const r = row.getBoundingClientRect();
          if (r.top < prevBottom - 1) dlOverlaps.push(`${sel}:row-vertical-overlap`);
          prevBottom = r.bottom;
          const dt = row.querySelector('dt')?.getBoundingClientRect();
          const dd = row.querySelector('dd')?.getBoundingClientRect();
          if (dt && dd) {
            const sideBySide = Math.abs(dt.top - dd.top) < 8;
            if (sideBySide && dd.left < dt.right + 4) {
              dlOverlaps.push(`${sel}:dt-dd-horizontal-collision`);
            }
            if (!sideBySide && dd.top < dt.bottom - 1) {
              dlOverlaps.push(`${sel}:dt-dd-vertical-overlap`);
            }
            if (dd.right > cardRect.right + 1) {
              dlOverlaps.push(`${sel}:dd-overflows-card`);
            }
          }
        }
      }
    }
    return { overflowX, dlOverlaps };
  });
  expect(mobileLayout.overflowX).toBeLessThanOrEqual(2);
  expect(mobileLayout.dlOverlaps).toEqual([]);

  const mobileAxe = await new AxeBuilder({ page }).include('main').analyze();
  expect(mobileAxe.violations).toEqual([]);

  // Desktop 1440px: semantic tables stay visible with separated headers and integer VND columns.
  await page.setViewportSize({ width: 1440, height: 900 });
  const desktopBatches = result.getByTestId('statement-batches-table');
  const desktopIssues = result.getByTestId('statement-issues-table');
  await expect(desktopBatches).toBeVisible();
  await expect(mobileBatches).toBeHidden();
  await expect(desktopIssues).toBeVisible();
  await expect(mobileIssues).toBeHidden();
  await expect(desktopBatches.getByTestId('statement-batch')).toHaveCount(2);
  await expect(desktopIssues.getByTestId('statement-issue')).toHaveCount(1);

  const desktopLayout = await page.evaluate(() => {
    const overflowX = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const tableOverlaps: string[] = [];
    for (const tableSel of [
      '[data-testid="statement-batches-table"]',
      '[data-testid="statement-issues-table"]',
    ]) {
      const table = document.querySelector(tableSel);
      if (!table) {
        tableOverlaps.push(`${tableSel}:missing`);
        continue;
      }
      for (const tr of table.querySelectorAll('tr')) {
        const cells = [...tr.querySelectorAll('th, td')].map((el) => el.getBoundingClientRect());
        for (let i = 1; i < cells.length; i += 1) {
          if (cells[i].left < cells[i - 1].right - 0.5) {
            tableOverlaps.push(`${tableSel}:col-${i - 1}-${i}-overlap`);
          }
        }
      }
    }
    return { overflowX, tableOverlaps };
  });
  expect(desktopLayout.overflowX).toBeLessThanOrEqual(2);
  expect(desktopLayout.tableOverlaps).toEqual([]);

  const desktopAxe = await new AxeBuilder({ page }).include('main').analyze();
  expect(desktopAxe.violations).toEqual([]);
});

test('History accepts a typed account on Enter when the scoped picker is unavailable', async ({
  page,
}) => {
  h.allowedStatuses.push(403);
  h.optionsFailure = errorReply(403, 'FORBIDDEN', 'corr-picker');
  h.listImports = [
    async (route) => {
      expect(new URL(route.request().url()).searchParams.get('carrier_account_id')).toBe(ACCOUNT);
      await route.fulfill({
        json: { data: { items: [], next_cursor: null }, meta: { correlation_id: 'corr-empty' } },
      });
    },
  ];
  await openPage(page, h);
  const history = historyRegion(page);
  await expect(history.getByText('corr-picker', { exact: true })).toBeHidden();
  await history.getByText('Chi tiết kỹ thuật').click();
  await expect(history.getByText('corr-picker', { exact: true })).toBeVisible();
  const input = history.getByRole('textbox', { name: 'Tài khoản hãng' });
  await input.fill(ACCOUNT);
  await input.press('Enter');
  await expect(history.getByTestId('history-empty')).toBeVisible();
  await history.getByRole('button', { name: 'Xóa lọc' }).click();
  await expect(history.getByTestId('history-empty')).toHaveCount(0);
  await expect(input).toHaveValue('');
});

test('event audit 08/12: a double activation of "Mở bản" and "Xem thêm" sends one read each', async ({
  page,
}) => {
  let listReads = 0;
  let openReads = 0;
  const page1 = {
    items: [makeSummaryPayload('STAGED', { id: IMPORT_1, revision: 2 })],
    next_cursor: 'cursor-2',
  };
  const page2 = {
    items: [makeSummaryPayload('BLOCKED', { id: IMPORT_2, revision: 1 })],
    next_cursor: null,
  };
  h.listImports = [
    async (route) => {
      listReads += 1;
      const more = new URL(route.request().url()).searchParams.has('cursor');
      await route.fulfill({
        json: { data: more ? page2 : page1, meta: { correlation_id: 'corr-hist' } },
      });
    },
  ];
  h.getImports = [
    async (route) => {
      openReads += 1;
      await route.fulfill({
        json: {
          data: makeImportPayload('STAGED', { id: IMPORT_1, revision: 2 }),
          meta: { correlation_id: 'corr-open' },
        },
      });
    },
  ];
  await openPage(page, h);
  const hist = historyRegion(page);
  await hist.getByRole('combobox', { name: 'Tài khoản hãng' }).selectOption(ACCOUNT);
  await expect(hist.getByTestId('history-row')).toHaveCount(1);
  const twice = (button: HTMLButtonElement) => {
    button.click();
    button.click();
  };
  await hist.getByTestId('history-more').evaluate(twice);
  await expect(hist.getByTestId('history-row')).toHaveCount(2);
  expect(listReads).toBe(2);
  await page.setViewportSize({ width: 390, height: 844 });
  await hist.getByRole('radio', { name: 'Bị chặn 1' }).check();
  await expect(hist.getByTestId('history-row')).toHaveCount(1);
  await expect(hist.getByRole('button', { name: 'Mở bản 1' })).toBeVisible();
  expect(
    await hist.getByTestId('history-row').evaluate((row) => getComputedStyle(row).display)
  ).toBe('grid');
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    )
  ).toBeLessThanOrEqual(1);
  await hist.getByRole('button', { name: 'Bỏ lọc Trạng thái các bản đã tải: Bị chặn' }).click();
  await expect(hist.getByTestId('history-row')).toHaveCount(2);
  expect(listReads).toBe(2);
  await hist.getByRole('button', { name: 'Mở bản 2' }).evaluate(twice);
  await expect(hist.getByTestId('statement-promotion-section')).toBeVisible();
  expect(openReads).toBe(1);
});

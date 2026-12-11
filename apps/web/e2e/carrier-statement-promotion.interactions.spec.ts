import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import {
  ACCOUNT,
  blockedIssuesPage1,
  blockedReport,
  ok,
  stagedIssuesPage,
  stagedReport,
} from '../src/tests/carrier-statement-validation-fixture';
import {
  IMPORT_1,
  OLD_IMPORT,
  PERIOD_OPEN_1,
  PERIOD_CLOSED_1,
  RAW_FILE_ID,
  TOKEN,
  makeImportPayload,
  makeSummaryPayload,
  makePeriod,
  periodsReply,
  promotionReply,
} from './carrier-statement-promotion-fixtures';
import {
  openPage,
  historyRegion,
  submitUpload,
  h,
  registerStatementHarness,
} from './carrier-statement-promotion-harness';

registerStatementHarness();

test('AC-IMP-04-26/27: BLOCKED shows no write while preserving validation report/issues; STAGED requires confirmation of period/account/revision/options and promotes (201) with axe-core clean', async ({
  page,
}) => {
  h.uploads = [
    {
      status: 201,
      json: { data: makeImportPayload('BLOCKED'), meta: { correlation_id: 'corr-up-blocked' } },
    },
    {
      status: 201,
      json: {
        data: makeImportPayload('STAGED', { id: IMPORT_1, revision: 2 }),
        meta: { correlation_id: 'corr-up-staged' },
      },
    },
  ];
  h.validations = [
    { status: 200, json: ok(blockedReport(), 'corr-val-blocked') },
    { status: 200, json: ok(stagedReport({ import_id: IMPORT_1 }), 'corr-val-staged') },
  ];
  h.issuePages = [
    { status: 200, json: ok(blockedIssuesPage1(), 'corr-iss-blocked') },
    { status: 200, json: ok(stagedIssuesPage({ import_id: IMPORT_1 }), 'corr-iss-staged') },
  ];
  h.periods = [
    periodsReply([
      makePeriod(PERIOD_OPEN_1, 'OPEN', '2026-12-01', '2026-12-15'),
      makePeriod(PERIOD_CLOSED_1, 'CLOSED', '2026-11-01', '2026-11-30'),
    ]),
  ];
  h.promotions = [promotionReply(201, {}, 'corr-promo-201')];

  await openPage(page, h);
  await submitUpload(page, 'bang-ke-blocked.csv');

  // BLOCKED: no write button, validation report & issues preserved, zero period/promotion requests.
  const blockedNotice = page.getByTestId('promotion-blocked-notice');
  await expect(blockedNotice).toBeVisible();
  await expect(blockedNotice.getByRole('button')).toHaveCount(0);
  await expect(page.getByTestId('promotion-open-dialog')).toHaveCount(0);
  await expect(page.getByTestId('validation-headline-risk')).toBeVisible();
  await expect(page.getByTestId('validation-issues-table')).toBeVisible();
  expect(h.seenPeriods).toHaveLength(0);
  expect(h.seenPromotions).toHaveLength(0);

  // STAGED: no period fetch until operator clicks promote CTA.
  await submitUpload(page, 'bang-ke-staged.csv');
  await expect(page.getByTestId('statement-promotion-section')).toBeVisible();
  await expect(page.getByTestId('validation-headline-warn')).toBeVisible();
  expect(h.seenPeriods).toHaveLength(0);

  await page.getByTestId('promotion-open-dialog').click();
  const dialog = page.getByTestId('statement-promotion-dialog');
  await expect(dialog).toBeVisible();
  await expect.poll(() => h.seenPeriods.length).toBe(1);
  expect(h.seenPeriods[0].params).toEqual({
    carrier_account_id: ACCOUNT,
    page: '1',
    page_size: '200',
  });
  expect(h.seenPeriods[0].auth).toBe(`Bearer ${TOKEN}`);

  // Only OPEN period is selectable; CLOSED period is excluded and noted.
  const select = dialog.getByTestId('promotion-period-select');
  await expect(select).toBeVisible();
  const optionsText = await select.locator('option').allTextContents();
  expect(optionsText.some((t) => t.includes('01/12/2026 – 15/12/2026'))).toBe(true);
  expect(optionsText.some((t) => t.includes('01/11/2026'))).toBe(false);
  await expect(dialog.getByTestId('promotion-closed-periods-note')).toContainText('1');

  // Confirmation summary shows account, revision, totals, and supersede options.
  await expect(dialog.getByTestId('promotion-summary-account')).toHaveText(
    `GHN · Kho chính · …${ACCOUNT.slice(-6)}`
  );
  await expect(dialog.getByTestId('promotion-summary-revision')).toHaveText('Bản 2 · bang-ke.csv');
  await expect(dialog.getByTestId('promotion-options-summary')).toContainText(
    'Thay thế bản cũ hơn'
  );

  // Cannot submit without selecting period & ticking confirmation checkbox.
  const submitBtn = dialog.getByTestId('promotion-confirm-submit');
  await expect(submitBtn).toBeDisabled();
  await select.selectOption(PERIOD_OPEN_1);
  const technical = dialog.getByTestId('promotion-summary-technical');
  for (const id of [ACCOUNT, IMPORT_1, PERIOD_OPEN_1]) {
    await expect(technical.getByText(id, { exact: true })).toBeHidden();
  }
  await technical.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  for (const id of [ACCOUNT, IMPORT_1, PERIOD_OPEN_1]) {
    await expect(technical.getByText(id, { exact: true })).toBeVisible();
  }
  await expect(submitBtn).toBeEnabled();
  await submitBtn.click();
  await expect(dialog.getByTestId('promotion-confirm-required')).toBeVisible();
  expect(h.seenPromotions).toHaveLength(0);

  // Accessibility check while dialog is open.
  const dialogAxe = await new AxeBuilder({ page })
    .include('dialog[open], [role="dialog"]')
    .analyze();
  expect(dialogAxe.violations).toEqual([]);

  // Tick confirmation checkbox and submit.
  await dialog.getByTestId('promotion-confirm-checkbox').check();
  await submitBtn.click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('promotion-created')).toBeVisible();
  await expect(page.getByTestId('promotion-result')).toContainText('corr-promo-201');
  await expect(page.getByTestId('promoted-batch')).toHaveCount(2);
  await expect(page.getByTestId('promotion-result')).toContainText('Tạo mới');
  await expect(page.getByTestId('promotion-result')).toContainText('Thay thế bản cũ');
  await expect(page.getByTestId('promotion-raw-file')).toHaveText('Đã liên kết');
  const resultTechnical = page.getByTestId('promotion-result-technical');
  await expect(resultTechnical.getByText(RAW_FILE_ID, { exact: true })).toBeHidden();
  await resultTechnical.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(resultTechnical.getByText(RAW_FILE_ID, { exact: true })).toBeVisible();
  const promotedBatch = page.getByTestId('promoted-batch').last();
  await expect(promotedBatch.getByText(OLD_IMPORT, { exact: true })).toBeHidden();
  await promotedBatch.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await expect(promotedBatch.getByText(OLD_IMPORT, { exact: true })).toBeVisible();

  expect(h.seenPromotions).toEqual([
    {
      importId: IMPORT_1,
      auth: `Bearer ${TOKEN}`,
      body: { period_id: PERIOD_OPEN_1 },
    },
  ]);

  const resultAxe = await new AxeBuilder({ page }).include('main').analyze();
  expect(resultAxe.violations).toEqual([]);
});

test('AC-IMP-04-27: History reopened STAGED revision promotes with 200 duplicate replay and preserves history list', async ({
  page,
}) => {
  h.listImports = [
    {
      status: 200,
      json: {
        data: {
          items: [makeSummaryPayload('STAGED', { id: IMPORT_1, revision: 2 })],
          next_cursor: null,
        },
        meta: { correlation_id: 'corr-hist-1' },
      },
    },
  ];
  h.getImports = [
    {
      status: 200,
      json: {
        data: makeImportPayload('STAGED', { id: IMPORT_1, revision: 2 }),
        meta: { correlation_id: 'corr-open-1' },
      },
    },
  ];
  h.periods = [periodsReply([makePeriod(PERIOD_OPEN_1, 'OPEN', '2026-12-01', '2026-12-15')])];
  h.promotions = [promotionReply(200, {}, 'corr-replay-200')];

  await openPage(page, h);
  const hist = historyRegion(page);
  await hist.getByRole('combobox', { name: 'Tài khoản hãng' }).selectOption(ACCOUNT);
  await expect(hist.getByTestId('history-row')).toHaveCount(1);

  await hist.getByRole('button', { name: 'Mở bản 2' }).click();
  await expect(hist.getByTestId('statement-promotion-section')).toBeVisible();

  await hist.getByTestId('promotion-open-dialog').click();
  const dialog = page.getByTestId('statement-promotion-dialog');
  await dialog.getByTestId('promotion-period-select').selectOption(PERIOD_OPEN_1);
  await dialog.getByTestId('promotion-confirm-checkbox').check();
  await dialog.getByTestId('promotion-confirm-submit').click();

  await expect(hist.getByTestId('promotion-replay')).toBeVisible();
  await expect(hist.getByTestId('promotion-replay')).toContainText(
    'đã được chuyển vào kỳ đối soát này trước đó'
  );
  await expect(hist.getByTestId('history-row')).toHaveCount(1);
  expect(h.seenPromotions).toHaveLength(1);
});

import { expect, test } from '@playwright/test';
import {
  ok,
  stagedIssuesPage,
  stagedReport,
} from '../src/tests/carrier-statement-validation-fixture';
import {
  IMPORT_1,
  PERIOD_OPEN_1,
  errorReply,
  makeImportPayload,
  makePeriod,
  periodsReply,
  promotionReply,
} from './carrier-statement-promotion-fixtures';
import {
  fulfillAnswer,
  h,
  openPage,
  registerStatementHarness,
  submitUpload,
} from './carrier-statement-promotion-harness';

registerStatementHarness();

test('validation follows the current revision’s verified promotion, not a pending or failed request', async ({
  page,
}) => {
  const revisions = [2, 3];
  const upload = (revision: number) => ({
    status: 201,
    json: { data: makeImportPayload('STAGED', { revision }), meta: { correlation_id: 'corr-up' } },
  });
  h.uploads = revisions.map(upload);
  h.validations = revisions.map((revision) => ({
    status: 200,
    json: ok(stagedReport({ import_id: IMPORT_1, revision })),
  }));
  h.issuePages = revisions.map(() => ({ status: 200, json: ok(stagedIssuesPage()) }));
  h.periods = [periodsReply([makePeriod(PERIOD_OPEN_1, 'OPEN', '2026-12-01', '2026-12-15')])];
  h.allowedStatuses.push(409);

  let releaseFailure!: () => void;
  const failedResponse = new Promise<void>((resolve) => {
    releaseFailure = resolve;
  });
  h.promotions = [
    async (route) => {
      await failedResponse;
      await fulfillAnswer(
        route,
        [errorReply(409, 'BATCH_EXISTS', 'corr-failed')],
        'promoteCarrierStatementImport',
        h.problems
      );
    },
    promotionReply(201),
    promotionReply(200, { revision: 3 }),
  ];

  await openPage(page, h);
  await submitUpload(page);
  const validation = page.getByTestId('validation-headline-warn');
  const notPromoted = 'Bảng kê chưa được đưa vào đối soát.';
  const promoted = 'Bảng kê đã được đưa vào đối soát.';
  const assertNotPromoted = async () => {
    await expect(validation).toContainText(notPromoted);
    await expect(validation).not.toContainText(promoted);
  };
  const dialog = page.getByTestId('statement-promotion-dialog');
  const openPromotion = async () => {
    await page.getByTestId('promotion-open-dialog').click();
    await dialog.getByTestId('promotion-period-select').selectOption(PERIOD_OPEN_1);
  };
  const confirm = async () => {
    await dialog.getByTestId('promotion-confirm-checkbox').check();
    await dialog.getByTestId('promotion-confirm-submit').click();
  };

  await assertNotPromoted();
  await openPromotion();
  await confirm();
  try {
    await expect.poll(() => h.seenPromotions.length).toBe(1);
    await assertNotPromoted();
  } finally {
    releaseFailure();
  }
  await expect(dialog.getByTestId('promotion-conflict-BATCH_EXISTS')).toBeVisible();
  await assertNotPromoted();

  await confirm();
  await expect(page.getByTestId('promotion-created')).toBeVisible();
  await expect(validation).toContainText(promoted);
  await expect(validation).not.toContainText(notPromoted);
  await expect(page.getByTestId('validation-warning')).toHaveCount(1);
  await expect(page.getByTestId('validation-statuses')).toHaveText('2 / 1 / 0');

  // A new revision of the same import identity never borrows the old receipt.
  await submitUpload(page, 'bang-ke-moi.csv');
  await assertNotPromoted();
  await openPromotion();
  await confirm();
  await expect(page.getByTestId('promotion-replay')).toBeVisible();
  await expect(validation).toContainText(promoted);
  await expect(validation).not.toContainText(notPromoted);
  expect(h.seenPromotions).toHaveLength(3);
});

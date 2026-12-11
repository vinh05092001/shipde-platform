import { expect, test } from '@playwright/test';
import {
  ACCOUNT,
  ok,
  stagedIssuesPage,
  stagedReport,
} from '../src/tests/carrier-statement-validation-fixture';
import {
  ORIGIN,
  IMPORT_1,
  IMPORT_2,
  PERIOD_OPEN_1,
  PERIOD_OPEN_2,
  TOKEN,
  makeImportPayload,
  makeSummaryPayload,
  makePeriod,
  makePromotionData,
  periodsReply,
  promotionReply,
  errorReply,
} from './carrier-statement-promotion-fixtures';
import {
  openPage,
  historyRegion,
  submitUpload,
  h,
  registerStatementHarness,
} from './carrier-statement-promotion-harness';

registerStatementHarness();

test('AC-IMP-04-28: closed period (409 PERIOD_CLOSED) refreshes open periods, wrong response identity fails closed, and unknown outcome never auto-retries', async ({
  page,
}) => {
  h.allowedStatuses.push(409, 503);
  h.uploads = [
    {
      status: 201,
      json: { data: makeImportPayload('STAGED'), meta: { correlation_id: 'corr-up-1' } },
    },
  ];
  h.validations = [{ status: 200, json: ok(stagedReport({ import_id: IMPORT_1 }), 'corr-val-1') }];
  h.issuePages = [
    { status: 200, json: ok(stagedIssuesPage({ import_id: IMPORT_1 }), 'corr-iss-1') },
  ];
  h.periods = [
    periodsReply(
      [
        makePeriod(PERIOD_OPEN_1, 'OPEN', '2026-12-01', '2026-12-15'),
        makePeriod(PERIOD_OPEN_2, 'OPEN', '2026-12-16', '2026-12-31'),
      ],
      'corr-p-initial'
    ),
    periodsReply(
      [
        makePeriod(PERIOD_OPEN_1, 'CLOSED', '2026-12-01', '2026-12-15'),
        makePeriod(PERIOD_OPEN_2, 'OPEN', '2026-12-16', '2026-12-31'),
      ],
      'corr-p-refreshed'
    ),
  ];
  h.promotions = [
    // 1. 409 PERIOD_CLOSED on PERIOD_OPEN_1
    errorReply(409, 'PERIOD_CLOSED', 'corr-closed-409'),
    // 2. 503 unknown outcome on PERIOD_OPEN_2 (must NOT auto-retry)
    errorReply(503, 'INTERNAL_ERROR', 'corr-unknown-503'),
    // 3. Explicit manual retry returns wrong period_id identity -> fails closed
    promotionReply(201, { period_id: PERIOD_OPEN_1 }, 'corr-wrong-id'),
  ];

  await openPage(page, h);
  await submitUpload(page);
  await page.getByTestId('promotion-open-dialog').click();

  const dialog = page.getByTestId('statement-promotion-dialog');
  await dialog.getByTestId('promotion-period-select').selectOption(PERIOD_OPEN_1);
  await dialog.getByTestId('promotion-confirm-checkbox').check();
  await dialog.getByTestId('promotion-confirm-submit').click();

  // Closed period alert + automatic period-list refresh removing PERIOD_OPEN_1.
  await expect(dialog.getByTestId('promotion-conflict-PERIOD_CLOSED')).toContainText(
    'Kỳ đối soát đã đóng'
  );
  await expect(dialog.getByTestId('promotion-conflict-PERIOD_CLOSED')).toContainText(
    'corr-closed-409'
  );
  await expect.poll(() => h.seenPeriods.length).toBe(2);
  const refreshedOptions = await dialog
    .getByTestId('promotion-period-select')
    .locator('option')
    .allTextContents();
  expect(refreshedOptions.some((t) => t.includes('01/12/2026'))).toBe(false);
  expect(refreshedOptions.some((t) => t.includes('16/12/2026'))).toBe(true);

  // Select PERIOD_OPEN_2, re-confirm, hit 503 -> unknown, ZERO auto-retry.
  await dialog.getByTestId('promotion-period-select').selectOption(PERIOD_OPEN_2);
  await dialog.getByTestId('promotion-confirm-checkbox').check();
  await dialog.getByTestId('promotion-confirm-submit').click();

  await expect(dialog.getByTestId('promotion-unknown')).toContainText('Chưa rõ kết quả chuyển');
  await expect(dialog.getByTestId('promotion-unknown')).toContainText('corr-unknown-503');
  await page.waitForTimeout(120);
  expect(h.seenPromotions).toHaveLength(2);
  // Period selector is frozen on PERIOD_OPEN_2 while unknown retry is active.
  await expect(dialog.getByTestId('promotion-period-select')).toBeDisabled();

  // Manual retry hits wrong period_id identity -> fails closed, no success shown, no retry button.
  await dialog.getByTestId('promotion-confirm-submit').click();
  await expect(dialog.getByTestId('promotion-identity-mismatch')).toContainText(
    'không khớp danh tính'
  );
  await expect(dialog.getByTestId('promotion-identity-mismatch')).toContainText('corr-wrong-id');
  await expect(page.getByTestId('promotion-result')).toHaveCount(0);
  await expect(dialog.getByTestId('promotion-confirm-submit')).toHaveCount(0);
  expect(h.seenPromotions).toHaveLength(3);
  expect(h.seenPromotions[2].body).toEqual({ period_id: PERIOD_OPEN_2 });
});

test('AC-IMP-04-28/29: 403 on period list enables manual UUID fallback; 403 on promotion locks write; stale revision and cross-tab session replacement drop in-flight answers; 401 clears session on sign-in click', async ({
  page,
}) => {
  h.allowedStatuses.push(401, 403);
  h.allowedFailures.push('net::ERR_ABORTED');

  let releaseSlowPromo!: () => void;
  const slowPromoGate = new Promise<void>((done) => {
    releaseSlowPromo = done;
  });

  h.listImports = [
    {
      status: 200,
      json: {
        data: {
          items: [
            makeSummaryPayload('STAGED', { id: IMPORT_2, revision: 3 }),
            makeSummaryPayload('STAGED', { id: IMPORT_1, revision: 2 }),
          ],
          next_cursor: null,
        },
        meta: { correlation_id: 'corr-list' },
      },
    },
  ];
  h.getImports = [
    {
      status: 200,
      json: {
        data: makeImportPayload('STAGED', { id: IMPORT_2, revision: 3 }),
        meta: { correlation_id: 'corr-open-3' },
      },
    },
    {
      status: 200,
      json: {
        data: makeImportPayload('STAGED', { id: IMPORT_1, revision: 2 }),
        meta: { correlation_id: 'corr-open-2' },
      },
    },
  ];
  h.periods = [
    // First open (rev 3): 403 on period list -> manual UUID fallback
    errorReply(403, 'FORBIDDEN', 'corr-p-403'),
    // Second open (rev 2): valid open period
    periodsReply([makePeriod(PERIOD_OPEN_1, 'OPEN', '2026-12-01', '2026-12-15')], 'corr-p-rev2'),
  ];
  h.promotions = [
    // Rev 3 manual UUID -> 403 revoked reconciliation:import_settlement_bank
    errorReply(403, 'FORBIDDEN', 'corr-promo-403'),
    // Rev 2 -> slow POST interrupted by cross-tab storage event
    async (route) => {
      await slowPromoGate;
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          data: makePromotionData({ import_id: IMPORT_1, revision: 2 }),
          meta: { correlation_id: 'corr-stale-tab' },
        }),
      });
    },
  ];

  await openPage(page, h);
  const hist = historyRegion(page);
  await hist.getByRole('combobox', { name: 'Tài khoản hãng' }).selectOption(ACCOUNT);

  // Open rev 3: GET /audit-periods returns 403 -> manual UUID input shown -> POST returns 403 -> locked.
  await hist.getByRole('button', { name: 'Mở bản 3' }).click();
  await hist.getByTestId('promotion-open-dialog').click();
  const dialog = page.getByTestId('statement-promotion-dialog');
  const deniedPeriods = dialog.getByTestId('promotion-periods-forbidden');
  await expect(deniedPeriods).toContainText(
    'Bạn cần quyền xem danh sách kỳ đối soát. Nếu có quyền nhập bảng kê đối soát, bạn vẫn có thể nhập mã kỳ đang mở của tài khoản hãng này.'
  );
  await expect(deniedPeriods).not.toContainText(
    /reconciliation:(?:run_review_audit|import_settlement_bank)/
  );
  const manual = dialog.getByTestId('promotion-manual-period');
  await expect(manual.getByTestId('promotion-manual-period-input')).toBeHidden();
  await manual.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  await manual.getByTestId('promotion-manual-period-input').fill(PERIOD_OPEN_1);
  await dialog.getByTestId('promotion-confirm-checkbox').check();
  await dialog.getByTestId('promotion-confirm-submit').click();
  await expect(dialog.getByTestId('promotion-forbidden')).toContainText(
    'Bạn cần quyền nhập bảng kê để chuyển dữ liệu.'
  );
  await expect(dialog.getByTestId('promotion-confirm-submit')).toHaveCount(0);
  await dialog.getByTestId('promotion-dialog-cancel').click();
  await expect(hist.getByTestId('promotion-banner-forbidden')).toBeVisible();
  await expect(hist.getByTestId('promotion-open-dialog')).toHaveCount(0);

  // Switch to rev 2: fresh promotion section, start slow POST, replace session from another tab.
  await hist.getByRole('button', { name: 'Mở bản 2' }).click();
  await expect(hist.getByTestId('promotion-open-dialog')).toBeVisible();
  await hist.getByTestId('promotion-open-dialog').click();
  const dialog2 = page.getByTestId('statement-promotion-dialog');
  await dialog2.getByTestId('promotion-period-select').selectOption(PERIOD_OPEN_1);
  await dialog2.getByTestId('promotion-confirm-checkbox').check();
  await dialog2.getByTestId('promotion-confirm-submit').click();
  await expect.poll(() => h.seenPromotions.length).toBe(2);

  await page.evaluate((oldTok) => {
    localStorage.setItem('shipde_token', 'newer-tab-token');
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'shipde_token',
        oldValue: oldTok,
        newValue: 'newer-tab-token',
      })
    );
  }, TOKEN);

  await expect(dialog2.getByTestId('promotion-replaced')).toBeVisible();
  releaseSlowPromo();
  await page.waitForTimeout(80);
  await expect(page.getByTestId('promotion-result')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-tab-token');
  await dialog2.getByTestId('promotion-dialog-cancel').click();
  await expect(dialog2).toHaveCount(0);

  // Restore token and verify 401 SESSION_INVALID clears stored auth on sign-in click.
  await page.evaluate((tok) => localStorage.setItem('shipde_token', tok), TOKEN);
  h.uploads = [
    {
      status: 201,
      json: { data: makeImportPayload('STAGED'), meta: { correlation_id: 'corr-up-401' } },
    },
  ];
  h.validations = [
    { status: 200, json: ok(stagedReport({ import_id: IMPORT_1 }), 'corr-val-401') },
  ];
  h.issuePages = [
    { status: 200, json: ok(stagedIssuesPage({ import_id: IMPORT_1 }), 'corr-iss-401') },
  ];
  h.periods = [periodsReply([makePeriod(PERIOD_OPEN_1, 'OPEN', '2026-12-01', '2026-12-15')])];
  h.promotions = [errorReply(401, 'SESSION_INVALID', 'corr-promo-401', { next_action: 'LOGIN' })];

  await submitUpload(page, 'bang-ke-401.csv');
  await page
    .getByTestId('statement-promotion-section')
    .first()
    .getByTestId('promotion-open-dialog')
    .click();
  const dialog3 = page.getByTestId('statement-promotion-dialog');
  await dialog3.getByTestId('promotion-period-select').selectOption(PERIOD_OPEN_1);
  await dialog3.getByTestId('promotion-confirm-checkbox').check();
  await dialog3.getByTestId('promotion-confirm-submit').click();
  const expired = dialog3.getByTestId('promotion-session');
  await expect(expired).toContainText('Phiên đăng nhập đã hết hạn');
  await expect(expired).toContainText('corr-promo-401');
  await expired.getByRole('link', { name: 'Đăng nhập lại' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  const stored = await page.evaluate(() =>
    ['shipde_token', 'shipde_user', 'shipde_merchant'].map((k) => localStorage.getItem(k))
  );
  expect(stored).toEqual([null, null, null]);
});

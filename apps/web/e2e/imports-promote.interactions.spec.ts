import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';
import { makeRow, rowsEnvelope, stubDetail, stubRows } from './imports-detail-support';
import {
  allowStatuses,
  API_PREFIX,
  detailEnvelope,
  errorEnvelope,
  historyEnvelope,
  makeSummary,
  mountScreen,
  registerImportsHarness,
  stubHistory,
} from './imports-support';
import { contractErrors } from './openapi-response';

// FEAT-COM-04 Slice B1d (AC-COM-04-10f): explicit confirmation, pending guard, truthful promoted
// or rejected state, refresh + superseded history, and 401/403/409/uncertain retry handling.
registerImportsHarness();

const REV2_ID = '11111111-1111-4111-8111-111111111111';
const REV1_ID = '11111111-1111-4111-8111-1111111110a1';
const REV3_ID = '11111111-1111-4111-8111-1111111110a3';
const PROMOTED_AT = '2026-12-05T08:30:00.000Z';
const PRIOR_PROMOTED_AT = '2026-12-01T07:15:00.000Z';

const stagedRev2 = makeSummary({
  id: REV2_ID,
  file_name: 'chi-nhanh-thang-12.csv',
  status: 'STAGED',
  revision: 2,
  total_rows: 10,
  valid_rows: 9,
  error_rows: 0,
  warning_rows: 1,
  promoted_at: null,
});
const promotedRev2 = makeSummary({
  ...stagedRev2,
  status: 'PROMOTED',
  promoted_at: PROMOTED_AT,
  updated_at: PROMOTED_AT,
});
const priorPromotedRev1 = makeSummary({
  id: REV1_ID,
  file_name: 'chi-nhanh-thang-11.csv',
  status: 'PROMOTED',
  revision: 1,
  total_rows: 8,
  valid_rows: 8,
  error_rows: 0,
  warning_rows: 0,
  promoted_at: PRIOR_PROMOTED_AT,
});
const supersededRev1 = makeSummary({
  ...priorPromotedRev1,
  status: 'SUPERSEDED',
  updated_at: PROMOTED_AT,
});

function promoteOkBody(overrides: Record<string, unknown> = {}, validateContract = true) {
  const json = {
    success: true,
    data: {
      id: REV2_ID,
      status: 'PROMOTED',
      promoted_rows_count: 10,
      promoted_at: PROMOTED_AT,
      superseded_revisions_count: 1,
      ...overrides,
    },
    meta: { correlation_id: 'corr-promote-200' },
  };
  if (validateContract) {
    expect(contractErrors('promoteImport', 200, json)).toEqual([]);
  }
  return json;
}

async function stubPromote(
  page: Page,
  id: string,
  handler: (route: Route, call: number) => Promise<void> | void
): Promise<Array<{ auth: string; method: string }>> {
  const calls: Array<{ auth: string; method: string }> = [];
  await page.route(`${API_PREFIX}/${id}/promote`, async (route) => {
    calls.push({
      auth: route.request().headers().authorization ?? '',
      method: route.request().method(),
    });
    await handler(route, calls.length);
  });
  return calls;
}

async function openRev2Detail(page: Page, token = 'promote-token'): Promise<void> {
  await mountScreen(page, token);
  await page.getByTestId('import-history-open').first().click();
  await expect(page.getByTestId('import-detail')).toBeVisible();
}

test('AC-COM-04-12b: warehouse scope denial stays local and confirmation applies the selected revision', async ({
  page,
}) => {
  allowStatuses(page, 403);
  const staged = { ...stagedRev2, template_type: 'warehouses' as const, file_name: 'kho.csv' };
  const prior = { ...priorPromotedRev1, template_type: 'warehouses' as const };
  let applied = false;
  const current = () =>
    applied ? { ...staged, status: 'PROMOTED' as const, promoted_at: PROMOTED_AT } : staged;
  const revisions = () => [
    current(),
    applied ? { ...prior, status: 'SUPERSEDED' as const } : prior,
  ];
  await stubHistory(page, () => ({ status: 200, json: historyEnvelope([]) }));
  await page.route(
    (url) =>
      url.pathname === '/api/v1/imports' && url.searchParams.get('template_type') === 'warehouses',
    (route) => route.fulfill({ json: historyEnvelope(revisions()) })
  );
  await stubDetail(page, REV2_ID, () => detailEnvelope(current(), revisions()));
  await stubRows(page, REV2_ID, () => ({ status: 200, json: rowsEnvelope([]) }));
  const calls = await stubPromote(page, REV2_ID, async (route, count) => {
    if (count === 1) {
      await route.fulfill(
        errorEnvelope(403, 'SCOPE_UNAUTHORIZED', 'corr-warehouse-scope', {
          fields: [
            {
              field: 'rows[2].scope_identifier',
              code: 'SCOPE_UNAUTHORIZED',
              message: 'BACKEND_ROW_SECRET',
            },
          ],
        })
      );
      return;
    }
    applied = true;
    await route.fulfill({ status: 200, json: promoteOkBody() });
  });

  await mountScreen(page, 'warehouse-token');
  await page.getByLabel('Loại dữ liệu').selectOption('warehouses');
  await page.getByTestId('import-history-open').first().click();
  const confirm = async () => {
    await page.getByTestId('import-promote-open').click();
    await expect(
      page.getByRole('dialog', { name: 'Xác nhận áp dụng danh sách kho hàng' })
    ).toBeVisible();
    await expect(page.getByTestId('import-promote-dialog')).toContainText(
      'kho hàng mặc định bị thay thế'
    );
    await page.getByTestId('promote-confirm-checkbox').check();
    await page.getByTestId('promote-confirm-submit').click();
  };
  await confirm();
  const error = page.getByTestId('import-promote-error');
  await expect(error).toContainText('ngoài phạm vi kho hàng');
  await expect(error).toContainText('dòng 2');
  await expect(error).toContainText('corr-warehouse-scope');
  await expect(error).not.toContainText('BACKEND_ROW_SECRET');
  await expect(page.getByTestId('imports-forbidden')).toHaveCount(0);

  await confirm();
  await expect(page.getByTestId('import-promote-success')).toContainText(
    'Đã áp dụng 10 dòng kho hàng'
  );
  await expect(page.getByTestId('import-history')).toContainText('Đã thay thế');
  expect(calls).toEqual([
    { auth: 'Bearer warehouse-token', method: 'POST' },
    { auth: 'Bearer warehouse-token', method: 'POST' },
  ]);
});

test('AC-COM-04-10f: explicit confirmation, pending lock, promoted state, refresh and superseded history', async ({
  page,
}) => {
  let promoted = false;
  await stubHistory(page, () => ({
    status: 200,
    json: historyEnvelope(
      promoted ? [promotedRev2, supersededRev1] : [stagedRev2, priorPromotedRev1]
    ),
  }));
  await stubDetail(page, REV2_ID, () =>
    detailEnvelope(
      promoted ? promotedRev2 : stagedRev2,
      promoted ? [promotedRev2, supersededRev1] : [stagedRev2, priorPromotedRev1]
    )
  );
  await stubRows(page, REV2_ID, () => ({
    status: 200,
    json: rowsEnvelope([makeRow(1, 'VALID')]),
  }));

  let release!: () => void;
  const calls = await stubPromote(page, REV2_ID, async (route) => {
    await new Promise<void>((done) => (release = done));
    promoted = true;
    await route.fulfill({ status: 200, json: promoteOkBody() });
  });

  await openRev2Detail(page, 'tok-promote-ok');
  await page.getByTestId('import-promote-open').click();

  const dialog = page.getByTestId('import-promote-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('chi-nhanh-thang-12.csv');
  await expect(dialog).toContainText('Phiên bản 2');
  await expect(dialog).toContainText('10 dòng tổng');
  await expect(dialog).toContainText('Đã thay thế');

  const dialogAxe = await new AxeBuilder({ page })
    .include('[data-testid="import-promote-dialog"]')
    .analyze();
  expect(dialogAxe.violations).toEqual([]);

  // Submitting before explicit confirmation sends nothing.
  await page.getByTestId('promote-confirm-submit').click();
  await expect(page.getByTestId('promote-confirm-required')).toBeVisible();
  expect(calls).toHaveLength(0);

  // Confirm and verify pending disabled state blocks double submit.
  await page.getByTestId('promote-confirm-checkbox').check();
  await page.getByTestId('promote-confirm-submit').click();
  await expect(page.getByTestId('promote-confirm-submit')).toBeDisabled();
  await expect(page.getByTestId('promote-confirm-submit')).toHaveText('Đang áp dụng…');
  await expect(page.getByTestId('promote-confirm-cancel')).toBeDisabled();
  await page.keyboard.press('Enter');
  await page.getByTestId('promote-confirm-submit').click({ force: true });
  expect(calls).toEqual([{ auth: 'Bearer tok-promote-ok', method: 'POST' }]);

  release();

  // Dialog closes; truthful promoted state, refreshed detail/history and superseded revision appear.
  await expect(dialog).toHaveCount(0);
  const success = page.getByTestId('import-promote-success');
  await expect(success).toBeVisible();
  await expect(success).toContainText('Đã áp dụng phiên bản 2');
  await expect(success).toContainText('10 dòng chi nhánh');
  await expect(success).toContainText('1 phiên bản đã áp dụng trước đó');
  await expect(success).toContainText('corr-promote-200');

  await expect(page.getByTestId('import-detail-status')).toHaveText('Đã áp dụng');
  await expect(page.getByTestId('import-detail-promoted-at')).toBeVisible();
  await expect(page.getByTestId('import-promote-open')).toHaveCount(0);
  await expect(page.getByTestId('import-revisions-superseded-count')).toContainText(
    '1 phiên bản đã bị thay thế'
  );
  const revisions = page.getByTestId('import-revision');
  await expect(revisions.nth(0)).toContainText('Đã áp dụng');
  await expect(revisions.nth(1)).toContainText('Đã thay thế');

  const historyRows = page.getByTestId('import-history-row');
  await expect(historyRows.nth(0)).toContainText('Đã áp dụng');
  await expect(historyRows.nth(1)).toContainText('Đã thay thế');

  const resultAxe = await new AxeBuilder({ page }).analyze();
  expect(resultAxe.violations).toEqual([]);
});

test('AC-COM-04-10f: an older STAGED revision is not eligible when a newer revision exists', async ({
  page,
}) => {
  const newerUpload = makeSummary({
    id: REV3_ID,
    file_name: 'chi-nhanh-moi-hon.csv',
    status: 'UPLOADED',
    revision: 3,
    total_rows: 0,
    valid_rows: 0,
    warning_rows: 0,
  });
  await stubHistory(page, () => ({
    status: 200,
    json: historyEnvelope([stagedRev2, newerUpload]),
  }));
  await stubDetail(page, REV2_ID, () => detailEnvelope(stagedRev2, [newerUpload, stagedRev2]));
  await stubRows(page, REV2_ID, () => ({ status: 200, json: rowsEnvelope([]) }));

  await openRev2Detail(page);
  await expect(page.getByTestId('import-detail-status')).toHaveText('Sẵn sàng áp dụng');
  await expect(page.getByTestId('import-promote-open')).toHaveCount(0);
  await expect(page.getByTestId('import-detail-note')).toContainText(
    'không còn là phiên bản mới nhất'
  );
});

test('AC-COM-04-10f: 403 SCOPE_UNAUTHORIZED rejects without locking the screen and lists row numbers safely', async ({
  page,
}) => {
  allowStatuses(page, 403);
  await stubHistory(page, () => ({ status: 200, json: historyEnvelope([stagedRev2]) }));
  await stubDetail(page, REV2_ID, () => detailEnvelope(stagedRev2));
  await stubRows(page, REV2_ID, () => ({ status: 200, json: rowsEnvelope([]) }));
  await stubPromote(page, REV2_ID, (route) =>
    route.fulfill(
      errorEnvelope(403, 'SCOPE_UNAUTHORIZED', 'corr-scope-403', {
        fields: [
          {
            field: 'rows[5].scope_identifier',
            code: 'SCOPE_UNAUTHORIZED',
            message: 'BACKEND_ROW_SECRET',
          },
          {
            field: 'rows[2].scope_identifier',
            code: 'SCOPE_UNAUTHORIZED',
            message: 'BACKEND_ROW_SECRET',
          },
        ],
      })
    )
  );

  await openRev2Detail(page);
  await page.getByTestId('import-promote-open').click();
  await page.getByTestId('promote-confirm-checkbox').check();
  await page.getByTestId('promote-confirm-submit').click();

  await expect(page.getByTestId('import-promote-dialog')).toHaveCount(0);
  await expect(page.getByTestId('imports-forbidden')).toHaveCount(0);
  const err = page.getByTestId('import-promote-error');
  await expect(err).toContainText('ngoài phạm vi chi nhánh');
  await expect(err).toContainText('dòng 2, 5');
  await expect(err).toContainText('corr-scope-403');
  await expect(err).not.toContainText('BACKEND_DIAGNOSTIC_SECRET_TEXT');
  await expect(err).not.toContainText('BACKEND_ROW_SECRET');
  await expect(page.getByTestId('import-detail')).toBeVisible();
  await expect(page.getByLabel('Chọn tệp CSV chi nhánh')).toBeEnabled();
});

test('AC-COM-04-10f: 403 FORBIDDEN locks the screen with its correlation id', async ({ page }) => {
  allowStatuses(page, 403);
  await stubHistory(page, () => ({ status: 200, json: historyEnvelope([stagedRev2]) }));
  await stubDetail(page, REV2_ID, () => detailEnvelope(stagedRev2));
  await stubRows(page, REV2_ID, () => ({ status: 200, json: rowsEnvelope([]) }));
  await stubPromote(page, REV2_ID, (route) =>
    route.fulfill(errorEnvelope(403, 'FORBIDDEN', 'corr-promote-403'))
  );

  await openRev2Detail(page);
  await page.getByTestId('import-promote-open').click();
  await page.getByTestId('promote-confirm-checkbox').check();
  await page.getByTestId('promote-confirm-submit').click();

  await expect(page.getByTestId('imports-forbidden')).toContainText('corr-promote-403');
  await expect(page.getByTestId('import-detail')).toHaveCount(0);
  await expect(page.getByLabel('Chọn tệp CSV chi nhánh')).toBeDisabled();
});

test('AC-COM-04-10f: 401 from promote locks the screen with session-expired guidance', async ({
  page,
}) => {
  allowStatuses(page, 401);
  await stubHistory(page, () => ({ status: 200, json: historyEnvelope([stagedRev2]) }));
  await stubDetail(page, REV2_ID, () => detailEnvelope(stagedRev2));
  await stubRows(page, REV2_ID, () => ({ status: 200, json: rowsEnvelope([]) }));
  await stubPromote(page, REV2_ID, (route) =>
    route.fulfill(errorEnvelope(401, 'SESSION_INVALID', 'corr-promote-401'))
  );

  await openRev2Detail(page);
  await page.getByTestId('import-promote-open').click();
  await page.getByTestId('promote-confirm-checkbox').check();
  await page.getByTestId('promote-confirm-submit').click();

  const session = page.getByTestId('imports-unauthorized');
  await expect(session).toContainText('Phiên đăng nhập đã hết hạn');
  await expect(session).toContainText('corr-promote-401');
  await expect(session.getByRole('link', { name: 'Đăng nhập lại' })).toBeVisible();
});

test('AC-COM-04-10f: 409 CONFLICT keeps confirmation open for retry; 400 IMPORT_ALREADY_PROMOTED refreshes truth', async ({
  page,
}) => {
  allowStatuses(page, 409, 400);
  let promoted = false;
  await stubHistory(page, () => ({
    status: 200,
    json: historyEnvelope([promoted ? promotedRev2 : stagedRev2]),
  }));
  await stubDetail(page, REV2_ID, () => detailEnvelope(promoted ? promotedRev2 : stagedRev2));
  await stubRows(page, REV2_ID, () => ({ status: 200, json: rowsEnvelope([]) }));

  const calls = await stubPromote(page, REV2_ID, (route, call) => {
    if (call === 1) return route.fulfill(errorEnvelope(409, 'CONFLICT', 'corr-promote-409'));
    promoted = true;
    return route.fulfill(errorEnvelope(400, 'IMPORT_ALREADY_PROMOTED', 'corr-already-400'));
  });

  await openRev2Detail(page);
  await page.getByTestId('import-promote-open').click();
  await page.getByTestId('promote-confirm-checkbox').check();
  await page.getByTestId('promote-confirm-submit').click();

  const conflict = page.getByTestId('import-promote-conflict');
  await expect(conflict).toBeVisible();
  await expect(conflict).toContainText('HTTP 409');
  await expect(conflict).toContainText('corr-promote-409');
  await expect(conflict).not.toContainText('BACKEND_DIAGNOSTIC_SECRET_TEXT');
  await expect(page.getByTestId('promote-confirm-submit')).toHaveText('Thử lại áp dụng');

  // Retry returns 400 IMPORT_ALREADY_PROMOTED -> closes dialog, shows safe notice, refreshes to PROMOTED.
  await page.getByTestId('promote-confirm-submit').click();
  expect(calls).toHaveLength(2);
  await expect(page.getByTestId('import-promote-dialog')).toHaveCount(0);
  const err = page.getByTestId('import-promote-error');
  await expect(err).toContainText('đã được áp dụng trước đó');
  await expect(err).toContainText('corr-already-400');
  await expect(page.getByTestId('import-detail-status')).toHaveText('Đã áp dụng');
  await expect(page.getByTestId('import-promote-open')).toHaveCount(0);
});

test('AC-COM-04-10f: 500 uncertain outcome reconciles to STAGED and succeeds on retry', async ({
  page,
}) => {
  allowStatuses(page, 500);
  let promoted = false;
  await stubHistory(page, () => ({
    status: 200,
    json: historyEnvelope([promoted ? promotedRev2 : stagedRev2]),
  }));
  await stubDetail(page, REV2_ID, () => detailEnvelope(promoted ? promotedRev2 : stagedRev2));
  await stubRows(page, REV2_ID, () => ({ status: 200, json: rowsEnvelope([]) }));

  const calls = await stubPromote(page, REV2_ID, (route, call) => {
    if (call === 1) return route.fulfill(errorEnvelope(500, 'INTERNAL_ERROR', 'corr-promote-500'));
    promoted = true;
    return route.fulfill({
      status: 200,
      json: promoteOkBody({ superseded_revisions_count: 0 }),
    });
  });

  await openRev2Detail(page);
  await page.getByTestId('import-promote-open').click();
  await page.getByTestId('promote-confirm-checkbox').check();
  await page.getByTestId('promote-confirm-submit').click();

  const uncertain = page.getByTestId('import-promote-uncertain');
  await expect(uncertain).toBeVisible();
  await expect(uncertain).toContainText('Chưa xác định');
  await expect(uncertain).toContainText('corr-promote-500');
  await expect(uncertain).not.toContainText('BACKEND_DIAGNOSTIC_SECRET_TEXT');
  await expect(page.getByTestId('promote-confirm-submit')).toBeDisabled();
  await expect(page.getByTestId('import-promote-success')).toHaveCount(0);

  // Operator reconciles first -> still STAGED -> then retries and commits.
  await page.getByTestId('import-promote-reconcile').click();
  await expect(page.getByTestId('import-promote-reconcile-status')).toContainText(
    'vẫn ở trạng thái Sẵn sàng áp dụng'
  );
  await expect(page.getByTestId('promote-confirm-submit')).toBeEnabled();
  await page.getByTestId('promote-confirm-submit').click();
  expect(calls).toHaveLength(2);
  await expect(page.getByTestId('import-promote-success')).toContainText('10 dòng chi nhánh');
  await expect(page.getByTestId('import-detail-status')).toHaveText('Đã áp dụng');
});

test('AC-COM-04-10f: off-contract 200 is treated as uncertain and reconciles to PROMOTED without resending', async ({
  page,
}) => {
  let detailCalls = 0;
  await stubHistory(page, () => ({
    status: 200,
    json: historyEnvelope([detailCalls > 1 ? promotedRev2 : stagedRev2]),
  }));
  await stubDetail(page, REV2_ID, (call) => {
    detailCalls = call;
    return detailEnvelope(call === 1 ? stagedRev2 : promotedRev2);
  });
  await stubRows(page, REV2_ID, () => ({ status: 200, json: rowsEnvelope([]) }));

  const calls = await stubPromote(page, REV2_ID, (route) =>
    route.fulfill({
      status: 200,
      json: promoteOkBody({ promoted_at: 'yesterday' }, false),
    })
  );

  await openRev2Detail(page);
  await page.getByTestId('import-promote-open').click();
  await page.getByTestId('promote-confirm-checkbox').check();
  await page.getByTestId('promote-confirm-submit').click();

  // Off-contract 200 must NOT claim success; it enters uncertain state.
  await expect(page.getByTestId('import-promote-uncertain')).toBeVisible();
  await expect(page.getByTestId('import-promote-success')).toHaveCount(0);

  // Reconciling discovers server actually committed -> updates to PROMOTED without a second POST.
  await page.getByTestId('import-promote-reconcile').click();
  await expect(page.getByTestId('import-promote-dialog')).toHaveCount(0);
  await expect(page.getByTestId('import-promote-success')).toContainText('Đã đối chiếu máy chủ');
  await expect(page.getByTestId('import-detail-status')).toHaveText('Đã áp dụng');
  expect(calls).toHaveLength(1);
});

test('AC-COM-04-10f: 400 REVISION_NOT_LATEST rejects, closes dialog and refreshes newer revision', async ({
  page,
}) => {
  allowStatuses(page, 400);
  const newerUpload = makeSummary({
    id: REV3_ID,
    file_name: 'chi-nhanh-moi-hon.csv',
    status: 'UPLOADED',
    revision: 3,
    total_rows: 0,
    valid_rows: 0,
    warning_rows: 0,
  });
  let raced = false;
  await stubHistory(page, () => ({
    status: 200,
    json: historyEnvelope(raced ? [newerUpload, stagedRev2] : [stagedRev2]),
  }));
  await stubDetail(page, REV2_ID, () =>
    detailEnvelope(stagedRev2, raced ? [newerUpload, stagedRev2] : [stagedRev2])
  );
  await stubRows(page, REV2_ID, () => ({ status: 200, json: rowsEnvelope([]) }));
  await stubPromote(page, REV2_ID, (route) => {
    raced = true;
    return route.fulfill(errorEnvelope(400, 'REVISION_NOT_LATEST', 'corr-not-latest'));
  });

  await openRev2Detail(page);
  await page.getByTestId('import-promote-open').click();
  await page.getByTestId('promote-confirm-checkbox').check();
  await page.getByTestId('promote-confirm-submit').click();

  await expect(page.getByTestId('import-promote-dialog')).toHaveCount(0);
  const err = page.getByTestId('import-promote-error');
  await expect(err).toContainText('đã có phiên bản mới hơn');
  await expect(err).toContainText('corr-not-latest');
  await expect(page.getByTestId('import-promote-open')).toHaveCount(0);
  await expect(page.getByTestId('import-detail-note')).toContainText(
    'không còn là phiên bản mới nhất'
  );
});

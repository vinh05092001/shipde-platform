import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  CarrierStatementImport,
  CarrierStatementPromotion,
  SettlementPeriod,
} from '@shipde/contracts';
import { PromoteStatementDialogBody } from '@/features/carrier-statements/PromoteStatementDialog';
import {
  PromotionResultView,
  PromotionStatusBanner,
  StatementPromotionSection,
} from '@/features/carrier-statements/StatementPromotionSection';

// FEAT-IMP-04 Slice B3: SSR rendering of BLOCKED no-write, STAGED CTA, confirmation dialog,
// created/superseded/replay result and failure banners.
const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const IMPORT_ID = '22222222-2222-4222-8222-222222222222';
const OLD_IMPORT = '88888888-8888-4888-8888-888888888888';
const PERIOD_ID = '33333333-3333-4333-8333-333333333333';
const BATCH_1 = '44444444-4444-4444-8444-444444444444';
const BATCH_2 = '55555555-5555-4555-8555-555555555555';
const ACTOR_ID = '66666666-6666-4666-8666-666666666666';
const RAW_FILE_ID = '77777777-7777-4777-8777-777777777777';

function statementFixture(status: 'STAGED' | 'BLOCKED'): CarrierStatementImport {
  return {
    id: IMPORT_ID,
    carrier_account_id: ACCOUNT,
    revision: 4,
    status,
    file_name: 'bang-ke-rev4.csv',
    file_size_bytes: 512,
    file_sha256: 'a'.repeat(64),
    mapping_version: 1,
    normalization_version: 1,
    line_count: 5,
    error_line_count: status === 'BLOCKED' ? 1 : 0,
    warning_line_count: 1,
    batches: [
      {
        batch_ref: 'LOT-01',
        line_count: 3,
        cod_total_vnd: 1_500_000,
        fee_total_vnd: 45_000,
        declared_cod_total_vnd: 1_500_000,
        declared_fee_total_vnd: 45_000,
        control_status: 'MATCHED',
      },
      {
        batch_ref: 'LOT-02',
        line_count: 2,
        cod_total_vnd: 600_000,
        fee_total_vnd: 30_000,
        declared_cod_total_vnd: 600_000,
        declared_fee_total_vnd: 30_000,
        control_status: 'MATCHED',
      },
    ],
    issues: [],
    issues_truncated: false,
    created_by: ACTOR_ID,
    created_at: '2026-12-06T03:00:00.000Z',
  };
}

const OPEN_PERIOD: SettlementPeriod = {
  id: PERIOD_ID,
  carrier_account_id: ACCOUNT,
  period_start: '2026-12-01',
  period_end: '2026-12-15',
  status: 'OPEN',
  closed_at: null,
  closed_by: null,
  created_by: ACTOR_ID,
  created_at: '2026-12-01T00:00:00.000Z',
};

const PROMOTION_DATA: CarrierStatementPromotion = {
  import_id: IMPORT_ID,
  revision: 4,
  period_id: PERIOD_ID,
  raw_source_file_id: RAW_FILE_ID,
  promoted_by: ACTOR_ID,
  promoted_at: '2026-12-06T04:15:00.000Z',
  batches: [
    {
      settlement_batch_id: BATCH_1,
      external_batch_ref: 'LOT-01',
      line_count: 3,
      carrier_reported_amount_vnd: 1_455_000,
      outcome: 'CREATED',
      superseded_import_id: null,
    },
    {
      settlement_batch_id: BATCH_2,
      external_batch_ref: 'LOT-02',
      line_count: 2,
      carrier_reported_amount_vnd: 570_000,
      outcome: 'SUPERSEDED',
      superseded_import_id: OLD_IMPORT,
    },
  ],
};

test('AC-IMP-04-26: BLOCKED statement renders read-only notice with zero write controls; STAGED renders promote trigger', () => {
  const blockedHtml = renderToStaticMarkup(
    <StatementPromotionSection
      token="tok"
      statement={statementFixture('BLOCKED')}
      onSignIn={() => {}}
    />
  );
  assert.match(blockedHtml, /data-testid="promotion-blocked-notice"/);
  assert.match(blockedHtml, /Không thể chuyển/);
  assert.doesNotMatch(blockedHtml, /<button/);
  assert.doesNotMatch(blockedHtml, /<form/);
  assert.doesNotMatch(blockedHtml, /promotion-open-dialog/);

  const stagedHtml = renderToStaticMarkup(
    <StatementPromotionSection
      token="tok"
      statement={statementFixture('STAGED')}
      onSignIn={() => {}}
    />
  );
  assert.match(stagedHtml, /data-testid="statement-promotion-section"/);
  assert.match(stagedHtml, /data-testid="promotion-open-dialog"/);
  assert.match(stagedHtml, /Bản 4|bản 4/);
  assert.ok(!stagedHtml.includes(ACCOUNT), 'the exact account appears in the confirmation dialog');
});

test('AC-IMP-04-26/28: confirmation dialog renders period, account, revision, net VND, supersede options, and 403 manual fallback', () => {
  const noop = () => {};
  const loadedHtml = renderToStaticMarkup(
    <PromoteStatementDialogBody
      statement={statementFixture('STAGED')}
      accountLabel="GHN · Kho chính · …111111"
      periodsLoading={false}
      periodsOutcome={{
        kind: 'loaded',
        periods: [OPEN_PERIOD],
        page: 1,
        hasMore: false,
        correlationId: 'corr-p1',
      }}
      openPeriods={[OPEN_PERIOD]}
      closedPeriodsCount={2}
      hasMorePeriods={false}
      manualMode={false}
      selectedPeriodId={PERIOD_ID}
      manualPeriodId=""
      selectedPeriod={OPEN_PERIOD}
      activePeriodId={PERIOD_ID}
      periodReady
      confirmed={false}
      missingPeriod={false}
      missingConfirm={false}
      submitting={false}
      promotionOutcome={null}
      frozenPeriodId={null}
      promotionLocked={false}
      onSelectPeriod={noop}
      onChangeManualPeriod={noop}
      onReloadPeriods={noop}
      onLoadMorePeriods={noop}
      onConfirmChange={noop}
      onCancelUnknownRetry={noop}
      onSubmit={noop}
      onClose={noop}
      onSignIn={noop}
    />
  );
  assert.match(loadedHtml, /01\/12\/2026 – 15\/12\/2026/);
  assert.ok(loadedHtml.includes(ACCOUNT));
  assert.ok(loadedHtml.includes(IMPORT_ID));
  assert.match(loadedHtml, /Bản 4 · bang-ke-rev4.csv/);
  assert.match(loadedHtml, /GHN · Kho chính · …111111/);
  assert.match(loadedHtml, /promotion-options-summary/);
  assert.match(loadedHtml, /Thay thế bản cũ hơn/);
  assert.match(loadedHtml, /promotion-confirm-checkbox/);
  assert.match(loadedHtml, /promotion-closed-periods-note/);

  // A denied period list explains the permissions and retains manual entry.
  const forbiddenPeriodsHtml = renderToStaticMarkup(
    <PromoteStatementDialogBody
      statement={statementFixture('STAGED')}
      periodsLoading={false}
      periodsOutcome={{ kind: 'forbidden', correlationId: 'corr-p403' }}
      openPeriods={[]}
      closedPeriodsCount={0}
      hasMorePeriods={false}
      manualMode
      selectedPeriodId=""
      manualPeriodId=""
      selectedPeriod={null}
      activePeriodId=""
      periodReady={false}
      confirmed={false}
      missingPeriod={false}
      missingConfirm={false}
      submitting={false}
      promotionOutcome={null}
      frozenPeriodId={null}
      promotionLocked={false}
      onSelectPeriod={noop}
      onChangeManualPeriod={noop}
      onReloadPeriods={noop}
      onLoadMorePeriods={noop}
      onConfirmChange={noop}
      onCancelUnknownRetry={noop}
      onSubmit={noop}
      onClose={noop}
      onSignIn={noop}
    />
  );
  assert.match(forbiddenPeriodsHtml, /Bạn cần quyền xem danh sách kỳ đối soát\./);
  assert.match(
    forbiddenPeriodsHtml,
    /Nếu có quyền nhập bảng kê đối soát, bạn vẫn có thể nhập mã kỳ đang mở của tài khoản hãng này\./
  );
  assert.doesNotMatch(
    forbiddenPeriodsHtml,
    /reconciliation:(?:run_review_audit|import_settlement_bank)/
  );
  assert.match(forbiddenPeriodsHtml, /promotion-manual-period-input/);
  assert.match(forbiddenPeriodsHtml, /corr-p403/);
});

test('AC-IMP-04-27/28: result view distinguishes 201 created vs 200 duplicate replay and banners cover revoked permission, closed period, and unknown outcome', () => {
  const createdHtml = renderToStaticMarkup(
    <PromotionResultView
      data={PROMOTION_DATA}
      replay={false}
      periodRange="01/12/2026 – 15/12/2026"
      correlationId="corr-201"
    />
  );
  assert.match(createdHtml, /data-testid="promotion-created"/);
  assert.match(createdHtml, /Tạo mới/);
  assert.match(createdHtml, /Thay thế bản cũ/);
  assert.ok(createdHtml.includes(OLD_IMPORT));
  assert.ok(createdHtml.includes(RAW_FILE_ID));
  assert.match(createdHtml, /corr-201/);

  const replayHtml = renderToStaticMarkup(
    <PromotionResultView
      data={PROMOTION_DATA}
      replay
      periodRange="01/12/2026 – 15/12/2026"
      correlationId="corr-200"
    />
  );
  assert.match(replayHtml, /data-testid="promotion-replay"/);
  assert.match(replayHtml, /đã được chuyển vào kỳ đối soát này trước đó/);

  const forbiddenBanner = renderToStaticMarkup(
    <PromotionStatusBanner
      outcome={{ kind: 'forbidden', correlationId: 'corr-403' }}
      onSignIn={() => {}}
    />
  );
  assert.match(forbiddenBanner, /Liên hệ chủ cửa hàng/);
  assert.match(forbiddenBanner, /corr-403/);

  const closedBanner = renderToStaticMarkup(
    <PromotionStatusBanner
      outcome={{ kind: 'conflict', conflictCode: 'PERIOD_CLOSED', correlationId: 'corr-409' }}
      onSignIn={() => {}}
    />
  );
  assert.match(closedBanner, /Kỳ đối soát đã đóng/);
  assert.match(closedBanner, /corr-409/);

  const mismatchBanner = renderToStaticMarkup(
    <PromotionStatusBanner
      outcome={{ kind: 'identity-mismatch', correlationId: 'corr-id' }}
      onSignIn={() => {}}
    />
  );
  assert.match(mismatchBanner, /không khớp danh tính/);
  assert.match(mismatchBanner, /không tự gửi lại/);
});

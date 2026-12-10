import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type {
  SettlementBatch,
  SettlementBatchPeriodTotals,
  SettlementBatchWaybill,
  SettlementBatchWaybillTotals,
} from '@shipde/contracts';
import { getNavigation } from '@/components/shell/navigation';
import { BatchReadError } from '@/features/settlement-batches/batch-api';
import { BatchTable, PeriodTotals } from '@/features/settlement-batches/BatchTable';
import { WaybillTable, WaybillTotals } from '@/features/settlement-batches/BatchWaybills';
import { ReadFailure } from '@/features/settlement-batches/ReadFailure';
import { BATCH_ID, batch, line, lineTotals, periodTotals } from './settlement-batches-fixtures';

// FEAT-BAT-01 Slice B: SCR-BATCH-01 renders the A2/A3 answers and every D24 state.
const html = (node: React.ReactElement) => renderToStaticMarkup(node);
const noop = () => {};
const asBatch = (v: Record<string, unknown>) => v as unknown as SettlementBatch;

test('AC-BAT-01-16: both statuses are separate badges next to the amount and stated count', () => {
  const unreported = asBatch(
    batch({
      id: '66666666-6666-4666-8666-666666666666',
      external_batch_ref: 'GHN-LOT-8',
      carrier_transfer_status: 'NOT_REPORTED',
      carrier_reported_on: null,
      bank_status: 'MATCHED_FULL',
      bank_received_amount_vnd: 1_500_000,
      carrier_reported_waybill_count: null,
    })
  );
  const out = html(
    <BatchTable
      batches={[asBatch(batch()), unreported]}
      openId={null}
      onOpen={noop}
      renderActions={(b) => <span data-testid={`action-${b.id}`} />}
    />
  );
  assert.match(
    out,
    new RegExp(
      `data-testid="transfer-${BATCH_ID}"[^>]*><span aria-hidden="true" class="status-dot"></span>Hãng báo đã chuyển<`
    )
  );
  assert.match(
    out,
    new RegExp(
      `data-testid="bank-${BATCH_ID}"[^>]*><span aria-hidden="true" class="status-dot"></span>Ngân hàng nhận thiếu<`
    )
  );
  // Money before the carrier report: bank full while the carrier has not reported (BR-BAT-01).
  assert.match(
    out,
    /data-testid="transfer-6666[^"]*"[^>]*><span aria-hidden="true" class="status-dot"><\/span>Hãng chưa báo chuyển</
  );
  assert.match(
    out,
    /data-testid="bank-6666[^"]*"[^>]*><span aria-hidden="true" class="status-dot"><\/span>Ngân hàng nhận đủ</
  );
  assert.match(out, /GHN-LOT-7/);
  assert.match(out, /Số nhập tay, chưa đối chiếu/);
  assert.match(out, /20\/11\/2026/);
  assert.match(out, /Không khai/);
  assert.match(out, new RegExp(`data-testid="action-${BATCH_ID}"`));

  const totals = html(
    <PeriodTotals totals={periodTotals() as unknown as SettlementBatchPeriodTotals} />
  );
  assert.match(totals, /aria-label="Số lô: 2"[^>]*data-tone="brand"/);
  assert.match(totals, /aria-label="Lô chưa có dữ liệu ngân hàng: 1"[^>]*data-tone="warn"/);

  assert.match(html(<BatchTable batches={[]} openId={null} onOpen={noop} />), /batches-empty/);
  const zero = html(
    <PeriodTotals
      totals={
        periodTotals({
          batch_count: 0,
          carrier_reported_amount_vnd: 0,
          carrier_reported_waybill_count: 0,
          batches_without_waybill_count: 0,
          bank_received_amount_vnd: 0,
          batches_without_bank_data: 0,
        }) as unknown as SettlementBatchPeriodTotals
      }
    />
  );
  assert.match(zero, /aria-label="Số lô: 0"[^>]*data-tone="neutral"/);
});

test('AC-BAT-01-17: member waybills with net, the signed difference and both control flags', () => {
  const lines = [
    line(),
    line({ id: BATCH_ID, row_number: 3, cod_vnd: 0, fee_total_vnd: 20_000, net_vnd: -20_000 }),
  ];
  const table = html(<WaybillTable lines={lines as unknown as SettlementBatchWaybill[]} />);
  assert.match(table, /GHN123/);
  assert.match(table, />- 20\.000 đ</);
  const mismatch = html(
    <WaybillTotals totals={lineTotals() as unknown as SettlementBatchWaybillTotals} />
  );
  assert.match(
    mismatch,
    /data-testid="control-status"[^>]*><span aria-hidden="true" class="status-dot"><\/span>Tổng dòng lệch số tiền lô</
  );
  assert.match(
    mismatch,
    /data-testid="count-status"[^>]*><span aria-hidden="true" class="status-dot"><\/span>Số vận đơn khớp số hãng khai</
  );
  assert.match(mismatch, /data-testid="difference"><span[^>]*>- 90\.000 đ</);
  const empty = html(
    <WaybillTotals
      totals={
        lineTotals({
          line_count: 0,
          cod_vnd: 0,
          fee_total_vnd: 0,
          net_vnd: 0,
          difference_vnd: -1_500_000,
          control_status: 'NO_LINES',
          carrier_reported_waybill_count: null,
          waybill_count_status: 'NOT_STATED',
        }) as unknown as SettlementBatchWaybillTotals
      }
    />
  );
  assert.match(empty, /Lô chưa có vận đơn/);
  assert.match(empty, /Hãng không khai số vận đơn/);
  assert.match(html(<WaybillTable lines={[]} />), /waybills-empty/);
});

test('AC-BAT-01-18: each failure kind has its own state with the lookup code', () => {
  const render = (kind: BatchReadError['kind'], onBack?: () => void) =>
    html(
      <ReadFailure
        failure={new BatchReadError(kind, 'corr-9')}
        title="T"
        onRetry={noop}
        onBack={onBack}
      />
    );
  assert.match(render('session'), /state-unauthenticated/);
  const forbidden = render('forbidden');
  assert.match(forbidden, /state-forbidden/);
  assert.match(forbidden, /<details[^>]*><summary>Chi tiết kỹ thuật<\/summary>.*corr-9/);
  const notFound = render('not-found', noop);
  assert.match(notFound, /state-not-found/);
  assert.match(notFound, /Chọn lại kỳ/);
  const down = render('unavailable');
  assert.match(down, /state-unavailable/);
  assert.match(down, /Thử lại/);
  assert.match(down, /<details[^>]*><summary>Chi tiết kỹ thuật<\/summary>.*corr-9/);
  assert.match(render('invalid'), /state-invalid/);
});

test('AC-BAT-01-19: the screen is in the navigation only with Run/review audit', () => {
  const ids = (perms: string[]) => getNavigation(perms).map((t) => t.id);
  assert.ok(ids(['reconciliation:run_review_audit']).includes('settlement-batches'));
  assert.equal(
    ids(['reconciliation:import_settlement_bank']).includes('settlement-batches'),
    false
  );
  const entry = getNavigation(['reconciliation:run_review_audit']).find(
    (t) => t.id === 'settlement-batches'
  );
  assert.equal(entry?.href, '/reconciliation/settlement-batches');
});

import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { StatementWaybillProcessingStatus } from '@shipde/contracts';
import { StatusError } from '@/features/processing-status/api';
import { FAILURE_TEXT } from '@/features/processing-status/labels';
import { answeredStoredSession } from '@/features/processing-status/ProcessingStatusPage';
import { StatusBody } from '@/features/processing-status/ProcessingStatusPanel';
import { continuationOf, type StatusView } from '@/features/processing-status/useStatusList';

// FEAT-MAT-04 Slice B1: rows (D12), paging (D14) and fixed failure states (D15).
const IMPORT = 'aaaaaaaa-0000-4000-8000-000000000001';
const SHIPMENT = 'dddddddd-0000-4000-8000-000000000004';
const row = (
  n: number,
  over: Partial<StatementWaybillProcessingStatus> = {}
): StatementWaybillProcessingStatus => ({
  normalized_waybill: `GHN${n}`,
  status: 'CARRIER_ONLY',
  first_row_number: n,
  line_count: 1,
  matched_shipment: null,
  ...over,
});
type Ready = Extract<StatusView, { phase: 'ready' }>;
const ready = (over: Partial<Ready> = {}): Ready => ({
  phase: 'ready',
  importStatus: 'STAGED',
  carrierAccountId: 'bbbbbbbb-0000-4000-8000-000000000002',
  items: [
    row(1, { status: 'MATCHED', matched_shipment: { id: SHIPMENT, in_scope: true } }),
    row(2, { status: 'MATCHED', matched_shipment: { id: null, in_scope: false } }),
    row(4, { line_count: 2 }),
    row(5, { status: 'AMBIGUOUS' }),
  ],
  nextCursor: null,
  correlationId: 'corr-1',
  more: 'idle',
  ...over,
});
const render = (view: StatusView) =>
  renderToStaticMarkup(
    <StatusBody importId={IMPORT} view={view} onRetry={() => {}} onMore={() => {}} />
  );
const failed = (kind: StatusError['kind']) =>
  render({ phase: 'failed', error: new StatusError(kind, 'corr-9') });

test('AC-MAT-04-10: one row per waybill with its status, first row, line count and shipment', () => {
  const html = render(ready());
  assert.match(
    html,
    /data-testid="status-row-1".*?GHN1.*?Đã khớp.*?Dòng đầu<\/span>1<\/td>.*?Số dòng<\/span>1<\/td>.*?Vận đơn Ship Dễ<\/span>.*?dddddddd-0000/
  );
  assert.match(html, /data-testid="status-row-2".*?Đã khớp.*?data-testid="status-scope-hidden"/);
  assert.match(
    html,
    /data-testid="status-row-4".*?Chỉ có ở hãng.*?Dòng đầu<\/span>4<\/td>.*?Số dòng<\/span>2<\/td>.*?Vận đơn Ship Dễ<\/span>—/
  );
  assert.match(html, /data-testid="status-row-5".*?Chưa rõ vận đơn.*?không tự chọn/);
  assert.match(html, /vận đơn Ship Dễ chưa được hãng tính phí/);
  assert.match(html, /Mã tra cứu: <code[^>]*>corr-1</);
  assert.doesNotMatch(html, /status-blocked|status-empty|status-more/);
});

test('AC-MAT-04-10: a BLOCKED statement says why every waybill is incomplete; empty is stated', () => {
  const blocked = render(
    ready({ importStatus: 'BLOCKED', items: [row(3, { status: 'DATA_INCOMPLETE' })] })
  );
  assert.match(blocked, /data-testid="status-blocked"[^>]*>Bảng kê đang bị chặn/);
  assert.match(blocked, /status-row-3.*?Thiếu dữ liệu/);
  assert.match(render(ready({ items: [] })), /data-testid="status-empty"/);
});

test('AC-MAT-04-12: a next page is offered once and a failed one keeps the loaded rows', () => {
  const html = render(ready({ nextCursor: 'cur' }));
  assert.match(html, /data-testid="status-more"[^>]*>Tải thêm</);
  assert.match(
    render(ready({ nextCursor: 'cur', more: 'loading' })),
    /disabled=""[^>]*>Đang tải…</
  );
  const broken = render(ready({ nextCursor: 'cur', more: new StatusError('unknown', 'corr-7') }));
  assert.match(broken, /status-row-5/);
  assert.match(broken, /data-testid="status-more-error-unknown".*?corr-7/);
  assert.match(broken, /data-testid="status-more"[^>]*>Tải thêm</);
  const next = continuationOf(ready());
  assert.equal(next.afterRow, 5);
  assert.deepEqual([...next.waybills], ['GHN1', 'GHN2', 'GHN4', 'GHN5']);
});

test('AC-MAT-04-13: every failure shows fixed text and the lookup code, never server text', () => {
  const notRun = failed('not_matched');
  assert.match(notRun, /chưa được ghép vận đơn/);
  assert.match(
    notRun,
    /href="\/reconciliation\/imports\/aaaaaaaa-0000-4000-8000-000000000001\/waybill-matches"/
  );
  assert.match(failed('forbidden'), /data-testid="state-forbidden".*?corr-9/);
  assert.match(
    failed('not_found'),
    /data-testid="status-error-not_found".*?ngoài phạm vi.*?corr-9/
  );
  assert.match(failed('expired'), /data-testid="status-error-expired".*?Tải lại trang.*?corr-9/);
  assert.match(failed('unknown'), /data-testid="state-error".*?Thử lại.*?corr-9/);
  assert.doesNotMatch(failed('not_found'), /status-run-match/);
  assert.match(render({ phase: 'loading' }), /Đang tải trạng thái xử lý/);
  for (const text of Object.values(FAILURE_TEXT)) assert.doesNotMatch(text, /undefined|SERVER/);
});

test('AC-MAT-04-13: a 401 signs out only the session that is still stored', () => {
  assert.equal(answeredStoredSession('t1', 't1'), true);
  assert.equal(answeredStoredSession('t1', 't2'), false);
  assert.equal(answeredStoredSession('t1', null), false);
  assert.equal(answeredStoredSession(null, null), false);
});

import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CarrierPerformanceRow } from '@shipde/contracts';
import {
  CarrierPerformanceError,
  type CarrierPerformancePayload,
  type RequestedWindow,
  type WindowFieldIssue,
} from '@/features/carrier-performance/api';
import {
  CarrierPerformanceBody,
  type CarrierPerformanceBodyProps,
} from '@/features/carrier-performance/CarrierPerformancePanel';
import {
  answeredStoredSession,
  canApplyResponse,
  isDraftWindowStale,
  type ReportView,
} from '@/features/carrier-performance/useCarrierPerformance';

const GHN_ROW: CarrierPerformanceRow = {
  carrier_code: 'GHN',
  shipments: 25,
  outcomes: { in_progress: 3, delivered: 18, returned: 2, cancelled: 1, lost_or_damaged: 1 },
  settled: 21,
  delivery_success_bps: 8571,
  return_bps: 952,
  with_exception: 4,
  exception_bps: 1600,
  cost: {
    charged_shipments: 20,
    charged_fee_total: 620_000,
    average_charged_fee: 31_000,
    quoted_fee_of_charged: 600_000,
    fee_variance_total: 20_000,
  },
};

const UNSETTLED_ROW: CarrierPerformanceRow = {
  carrier_code: 'VIETTEL_POST',
  shipments: 4,
  outcomes: { in_progress: 3, delivered: 0, returned: 0, cancelled: 1, lost_or_damaged: 0 },
  settled: 0,
  delivery_success_bps: null,
  return_bps: null,
  with_exception: 0,
  exception_bps: 0,
  cost: {
    charged_shipments: 0,
    charged_fee_total: 0,
    average_charged_fee: null,
    quoted_fee_of_charged: 0,
    fee_variance_total: 0,
  },
};

const PAYLOAD: CarrierPerformancePayload = {
  data: {
    from: '2026-11-01',
    to: '2026-11-30',
    time_zone: 'Asia/Ho_Chi_Minh',
    scope: 'GRANTED',
    carriers: [GHN_ROW, UNSETTLED_ROW],
  },
  correlationId: 'corr-screen-1',
  evaluatedAt: '2026-12-05T05:30:00.000Z',
};

function renderBody(over: Partial<CarrierPerformanceBodyProps> = {}): string {
  const props: CarrierPerformanceBodyProps = {
    view: { phase: 'ready', report: PAYLOAD },
    draftFrom: '2026-11-01',
    draftTo: '2026-11-30',
    clientIssues: [],
    requestedWindow: null,
    staleDraft: false,
    onFromChange: () => {},
    onToChange: () => {},
    onApply: () => {},
    onResetDefault: () => {},
    onRetry: () => {},
    ...over,
  };
  return renderToStaticMarkup(<CarrierPerformanceBody {...props} />);
}

test('AC-DASH-02-06: ready view renders comparison table, null rates as — (never 0%), integer VND, scope and metadata', () => {
  const html = renderBody();
  assert.match(html, /data-testid="carrier-performance-table"/);
  assert.match(html, /data-testid="carrier-performance-mobile-list"/);
  assert.match(html, /data-testid="carrier-row-GHN"/);
  assert.match(html, /85,71%/);
  assert.match(html, /9,52%/);
  assert.match(html, /16,00%/);
  assert.match(html, /620\.000 ₫/);
  assert.match(html, /600\.000 ₫/);
  assert.match(html, /31\.000 ₫/);
  assert.match(html, /\+20\.000 ₫/);
  assert.match(html, /Cao hơn báo giá/);

  // Unsettled carrier shows — and "Chưa kết thúc", never 0,00% for delivery/return
  assert.match(html, /data-testid="carrier-success-rate-VIETTEL_POST"[^>]*><div>—<\/div>/);
  assert.match(html, /data-testid="carrier-return-rate-VIETTEL_POST"[^>]*><div>—<\/div>/);
  assert.match(html, /Chưa có cước hãng/);

  // Scope, window, evaluated_at and correlation_id
  assert.match(html, /01\/11\/2026 – 30\/11\/2026/);
  assert.match(html, /Kho &amp; chi nhánh được cấp quyền/);
  assert.match(html, /Asia\/Ho_Chi_Minh/);
  assert.match(html, /corr-screen-1/);
  assert.doesNotMatch(html, /carrier-performance-stale-window|carrier-performance-empty/);
});

test('AC-DASH-02-08: editing dates shows stale-window banner and pure stale/order guards work', () => {
  const readyView: ReportView = { phase: 'ready', report: PAYLOAD };
  assert.equal(isDraftWindowStale(readyView, '2026-11-01', '2026-11-30'), false);
  assert.equal(isDraftWindowStale(readyView, '2026-11-10', '2026-11-30'), true);
  assert.equal(isDraftWindowStale({ phase: 'loading' }, '2026-11-10', '2026-11-30'), false);

  assert.equal(canApplyResponse(false, 2, 2), true);
  assert.equal(canApplyResponse(true, 2, 2), false);
  assert.equal(canApplyResponse(false, 1, 2), false);

  const html = renderBody({ draftFrom: '2026-11-10', staleDraft: true });
  assert.match(html, /data-testid="carrier-performance-stale-window"/);
  assert.match(html, /01\/11\/2026 – 30\/11\/2026/);
});

test('AC-DASH-02-07 & AC-DASH-02-09: empty, loading, client validation and failure states render dedicated UI', () => {
  const emptyHtml = renderBody({
    view: {
      phase: 'ready',
      report: { ...PAYLOAD, data: { ...PAYLOAD.data, scope: 'SHOP', carriers: [] } },
    },
    requestedWindow: { from: '2026-11-01', to: '2026-11-30' } as RequestedWindow,
  });
  assert.match(emptyHtml, /data-testid="carrier-performance-empty"/);
  assert.match(emptyHtml, /data-testid="carrier-performance-empty-default"/);
  assert.match(emptyHtml, /Phạm vi: Toàn shop/);

  const loadingHtml = renderBody({ view: { phase: 'loading' } });
  assert.match(loadingHtml, /Đang tải báo cáo hiệu suất hãng vận chuyển/);

  const clientIssues: WindowFieldIssue[] = [{ field: 'from', code: 'AFTER_TO' }];
  const invalidHtml = renderBody({ clientIssues });
  assert.match(invalidHtml, /data-testid="carrier-performance-validation"/);
  assert.match(invalidHtml, /aria-invalid="true"/);
  assert.match(invalidHtml, /Ngày bắt đầu không được sau ngày kết thúc/);

  const serverValHtml = renderBody({
    view: {
      phase: 'failed',
      error: new CarrierPerformanceError('validation', 'corr-400', [
        { field: 'from', code: 'IN_FUTURE' },
      ]),
    },
  });
  assert.match(serverValHtml, /data-testid="carrier-performance-error-validation"/);
  assert.match(serverValHtml, /Ngày bắt đầu không được lớn hơn ngày hôm nay/);
  assert.match(serverValHtml, /corr-400/);

  const busyHtml = renderBody({
    view: { phase: 'failed', error: new CarrierPerformanceError('busy', 'corr-503') },
  });
  assert.match(busyHtml, /data-testid="carrier-performance-error-busy".*?corr-503.*?Thử lại/);

  const unavailableHtml = renderBody({
    view: { phase: 'failed', error: new CarrierPerformanceError('unavailable', 'corr-500') },
  });
  assert.match(
    unavailableHtml,
    /data-testid="carrier-performance-error-unavailable".*?corr-500.*?Thử lại/
  );
});

test('AC-DASH-02-10: 403 renders ForbiddenPanel and 401 only signs out the still-stored session', () => {
  const forbiddenHtml = renderBody({
    view: { phase: 'failed', error: new CarrierPerformanceError('forbidden', 'corr-403') },
  });
  assert.match(forbiddenHtml, /data-testid="state-forbidden".*?corr-403/);
  assert.match(forbiddenHtml, /shipment:track_exceptions/);
  assert.match(
    forbiddenHtml,
    /<details[^>]*>.*?<summary[^>]*>Chi tiết kỹ thuật<\/summary>.*?shipment:track_exceptions/
  );

  const expiredHtml = renderBody({
    view: { phase: 'failed', error: new CarrierPerformanceError('expired', 'corr-401') },
  });
  assert.match(expiredHtml, /data-testid="carrier-performance-error-expired".*?Tải lại trang/);

  assert.equal(answeredStoredSession('tok-a', 'tok-a'), true);
  assert.equal(answeredStoredSession('tok-a', 'tok-b'), false);
  assert.equal(answeredStoredSession('tok-a', null), false);
  assert.equal(answeredStoredSession(null, null), false);
});

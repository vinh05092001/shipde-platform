import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { LateDeliveryCheck } from '@shipde/contracts';
import type { LateCheckOutcome } from '@/features/late-delivery/api';
import { LateCheckResult } from '@/features/late-delivery/LateCheckResult';
import { LateDeliveryPanel } from '@/features/late-delivery/LateDeliveryPanel';
import { FAILURE_TEXT, formatMinutes } from '@/features/late-delivery/labels';

// FEAT-AUD-06 Slice B: the stored result on screen (D14) and the fixed failure text (D15).
const finding = (row: number) => ({
  row_number: row,
  waybill: `GHN${row}`,
  shipment_id: 'dddddddd-0000-4000-8000-000000000004',
  outcome: 'LATE_SUSPECTED' as const,
  evidence_level: 'SUSPECTED' as const,
  picked_up_at: '2026-12-01T00:00:00.000Z',
  delivered_at: '2026-12-02T01:30:00.000Z',
  transit_minutes: 1530,
  over_minutes: 90,
  delivery_attempts: 3,
});
const check = (over: Partial<LateDeliveryCheck> = {}): LateDeliveryCheck => ({
  import_id: 'aaaaaaaa-0000-4000-8000-000000000001',
  carrier_account_id: 'bbbbbbbb-0000-4000-8000-000000000002',
  reference_hours: 24,
  evidence_level: 'SUSPECTED',
  unverified_evidence: ['DELIVERY_POLICY', 'DELAY_CAUSE'],
  line_count: 6,
  counts: { ON_TIME: 1, LATE_SUSPECTED: 2, NOT_DELIVERED: 1, NO_SHIPMENT: 1, UNVERIFIABLE: 1 },
  findings: [finding(2), finding(5)],
  findings_truncated: false,
  checked_by: 'cccccccc-0000-4000-8000-000000000003',
  checked_at: '2026-12-04T03:00:00.000Z',
  ...over,
});
const render = (outcome: Partial<LateCheckOutcome> = {}) =>
  renderToStaticMarkup(
    <LateCheckResult
      outcome={{ check: check(), created: true, correlationId: 'corr-1', ...outcome }}
    />
  );

test('AC-AUD-06-06: a fresh result shows the suspicion notice, counts and every listed candidate', () => {
  const html = render();
  assert.match(html, /Đã kiểm tra giao trễ/);
  assert.match(html, /Vừa kiểm tra 6 dòng với mốc 24 giờ/);
  assert.match(html, /data-testid="late-suspicion"[^>]*>Đây chỉ là nghi vấn/);
  assert.match(html, /Không có số tiền nào được tính/);
  assert.ok(html.indexOf('late-suspicion') < html.indexOf('late-findings'));
  assert.match(html, /data-testid="late-count-LINES".*?>6</);
  assert.match(html, /data-testid="late-count-LATE_SUSPECTED".*?>2</);
  assert.match(html, /data-testid="late-count-UNVERIFIABLE".*?>1</);
  assert.match(html, /data-testid="late-finding-2"/);
  assert.match(html, /data-testid="late-finding-5"/);
  assert.match(html, /25 giờ 30 phút/);
  assert.match(html, /1 giờ 30 phút/);
  assert.match(html, /Có thể là nguyên nhân, chưa xác minh/);
  assert.match(html, /Mã tra cứu: <span[^>]*>corr-1</);
  assert.doesNotMatch(html, /late-truncated|late-none/);
});

test('AC-AUD-06-06: a stored result says nothing was recomputed; none and truncated are stated', () => {
  assert.match(render({ created: false }), /Kết quả đã lưu cho mốc này.*hệ thống không tính lại/);
  const none = check({
    counts: { ON_TIME: 3, LATE_SUSPECTED: 0, NOT_DELIVERED: 0, NO_SHIPMENT: 0, UNVERIFIABLE: 0 },
    line_count: 3,
    findings: [],
  });
  const empty = render({ check: none });
  assert.match(empty, /data-testid="late-none"/);
  assert.doesNotMatch(empty, /late-findings/);
  const many = check({
    counts: { ON_TIME: 0, LATE_SUSPECTED: 130, NOT_DELIVERED: 0, NO_SHIPMENT: 0, UNVERIFIABLE: 0 },
    line_count: 130,
    findings: Array.from({ length: 100 }, (_, i) => finding(i + 1)),
    findings_truncated: true,
  });
  assert.match(render({ check: many }), /Chỉ hiện 100 dòng đầu; còn 30 dòng/);
});

test('AC-AUD-06-06: the screen opens with an empty reference and no result', () => {
  const html = renderToStaticMarkup(
    <LateDeliveryPanel
      importId="aaaaaaaa-0000-4000-8000-000000000001"
      token="t"
      onExpired={() => {}}
    />
  );
  assert.match(html, /<input[^>]*id="late-reference"[^>]*value=""/);
  assert.match(html, /data-testid="late-run"/);
  assert.doesNotMatch(html, /late-result|late-pending|late-error/);
});

test('AC-AUD-06-08: failure text is fixed per kind and minutes read as hours and minutes', () => {
  for (const text of Object.values(FAILURE_TEXT)) {
    assert.ok(text.length > 20);
    assert.doesNotMatch(text, /SERVER|undefined/);
  }
  assert.match(FAILURE_TEXT.forbidden, /Không có kết quả nào được lưu/);
  assert.match(FAILURE_TEXT.unknown, /Thử lại/);
  assert.equal(formatMinutes(45), '45 phút');
  assert.equal(formatMinutes(120), '2 giờ');
  assert.equal(formatMinutes(1530), '25 giờ 30 phút');
});

test('AC-AUD-06-06: the findings table scrolls inside a named keyboard-focusable region and the waybill stays whole', () => {
  const html = render();
  const region = html.match(/<div[^>]*data-testid="late-findings-scroll"[^>]*>/)?.[0] ?? '';
  assert.match(region, /role="region"/);
  assert.match(region, /aria-label="Các dòng nghi giao trễ"/);
  assert.match(region, /tabindex="0"/);
  assert.match(region, /overflow-x-auto/);
  assert.ok(html.indexOf('late-findings-scroll') < html.indexOf('data-testid="late-findings"'));
  const waybill = html.match(/<td[^>]*>GHN2<\/td>/)?.[0] ?? '';
  assert.match(waybill, /whitespace-nowrap/);
  assert.doesNotMatch(waybill, /break-all/);
  // An empty result has no table and so no scroll region to focus.
  const none = check({
    counts: { ON_TIME: 3, LATE_SUSPECTED: 0, NOT_DELIVERED: 0, NO_SHIPMENT: 0, UNVERIFIABLE: 0 },
    line_count: 3,
    findings: [],
  });
  assert.doesNotMatch(render({ check: none }), /late-findings-scroll/);
});

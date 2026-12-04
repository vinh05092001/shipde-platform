import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ClaimTrackingEvent } from '@shipde/contracts';
import {
  STATUS_LABEL,
  agingLine,
  eventLines,
  formatVnd,
  unpaidLine,
} from '@/features/claim-tracking/tracking-view';
import { partial, reference, supplement } from './claim-tracking-fixture';

// FEAT-CLM-04 Slice B1 (D17): what the tracking section says, from the decoded read alone.
const asEvent = (v: unknown) => v as ClaimTrackingEvent;

test('AC-CLM-04-13: amounts, aging and each step read in Vietnamese and Vietnam time', () => {
  assert.equal(formatVnd(150000), '150.000 ₫');
  assert.equal(formatVnd(0), '0 ₫');
  assert.equal(agingLine('2026-11-30T01:00:00Z', 4), '4 ngày, từ 08:00 30/11/2026');
  assert.equal(agingLine(null, null), 'Chưa có');
  assert.equal(STATUS_LABEL.IN_REVIEW, 'Hãng đang xem xét');
  const ref = eventLines(asEvent(reference));
  assert.equal(ref.title, 'Ghi nhận mã khiếu nại của hãng');
  assert.match(ref.detail, /^GHN-CLM\/2026\.001\. Trạng thái sau bước: Hãng đang xem xét\.$/);
  const response = eventLines(asEvent(partial));
  assert.equal(response.title, 'Hãng chấp nhận một phần');
  assert.equal(
    response.detail,
    'Tổng hãng chấp nhận: 150.000 ₫. Trạng thái sau bước: Hãng đã chấp nhận.'
  );
  const rejected = eventLines(asEvent({ ...partial, outcome: 'REJECTED', accepted_amount: 0 }));
  assert.equal(rejected.title, 'Hãng từ chối');
  const sup = eventLines(asEvent(supplement));
  assert.equal(sup.title, 'Gửi bổ sung cho hãng');
  assert.equal(sup.detail, 'Trạng thái sau bước: Đã gửi, chờ hãng phản hồi.');
});

test('AC-CLM-04-14: the unpaid warning carries acceptance time, days and tier', () => {
  assert.equal(
    unpaidLine({ accepted_at: '2026-12-01T09:30:00Z', days: 2, aging_tier: 3 }),
    'Hãng đã chấp nhận nhưng chưa nhận đủ tiền: 2 ngày, từ 16:30 01/12/2026; mức nhắc 3.'
  );
  assert.equal(
    unpaidLine({ accepted_at: '2026-12-04T03:00:00Z', days: 0, aging_tier: null }),
    'Hãng đã chấp nhận nhưng chưa nhận đủ tiền: 0 ngày, từ 10:00 04/12/2026; chưa đến mức nhắc đầu tiên.'
  );
  assert.equal(unpaidLine(null), null);
});

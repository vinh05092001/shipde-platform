import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SettlementPeriod } from '@shipde/contracts';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { carrierAccountLabels } from '@/features/carriers/accounts/useCarrierAccountLabels';
import { Dialog } from '@/components/ui/dialog';
import { PeriodError } from '@/features/settlement-periods/period-api';
import { ListFailure, PeriodTable } from '@/features/settlement-periods/PeriodTable';
import { DialogBody } from '@/features/settlement-periods/TransitionDialog';

// FEAT-BAT-03 Slice B: the period list states and the close/reopen dialog states (D13–D17).
const html = (node: React.ReactElement) => renderToStaticMarkup(node);
const noop = () => {};
const USER = '22222222-2222-4222-8222-222222222222';
const open = {
  id: '11111111-1111-4111-8111-111111111111',
  carrier_account_id: '33333333-3333-4333-8333-333333333333',
  period_start: '2026-11-01',
  period_end: '2026-11-30',
  status: 'OPEN',
  closed_at: null,
  closed_by: null,
  created_by: USER,
  created_at: '2026-12-01T01:00:00.000Z',
} as SettlementPeriod;
const closed = {
  ...open,
  id: '44444444-4444-4444-8444-444444444444',
  status: 'CLOSED',
  closed_at: '2026-12-04T03:00:00.000Z',
  closed_by: USER,
} as SettlementPeriod;
const label = carrierAccountLabels({
  kind: 'ok',
  options: [{ id: open.carrier_account_id, label: 'GHN · Kho miền Bắc · …333333' }],
});
const body = (period: SettlementPeriod, extra: Partial<Parameters<typeof DialogBody>[0]> = {}) =>
  html(
    <Dialog open>
      <DialogBody
        period={period}
        reason=""
        note=""
        problem={null}
        failure={null}
        busy={false}
        onReason={noop}
        onNote={noop}
        onSubmit={noop}
        onCancel={noop}
        {...extra}
      />
    </Dialog>
  );

test('AC-BAT-03-08: rows show status, close time and the action each status allows', () => {
  const out = html(<PeriodTable periods={[open, closed]} accountLabel={label} onAction={noop} />);
  assert.match(out, new RegExp(`data-testid="status-${open.id}"[^>]*>(?:(?!</td>)[^])*?Đang mở<`));
  assert.match(
    out,
    new RegExp(`data-testid="status-${closed.id}"[^>]*>(?:(?!</td>)[^])*?Đã đóng<`)
  );
  assert.match(out, /01\/11\/2026 – 30\/11\/2026/);
  assert.match(out, /aria-label="Đóng kỳ"/);
  assert.match(out, /aria-label="Mở lại kỳ"/);
  assert.match(
    html(<PeriodTable periods={[]} accountLabel={label} onAction={noop} />),
    /periods-empty/
  );
});

test('AC-BAT-03-08/11: each list failure is its own state; a 401 promises no lookup code', () => {
  const session = html(<ListFailure failure={new PeriodError('session', 'c-1')} onRetry={noop} />);
  assert.match(session, /state-unauthenticated/);
  assert.doesNotMatch(session, /Mã tra cứu|c-1/);
  const forbidden = html(
    <ListFailure failure={new PeriodError('forbidden', 'c-2')} onRetry={noop} />
  );
  assert.match(forbidden, /state-forbidden/);
  assert.match(forbidden, /c-2/);
  const down = html(<ListFailure failure={new PeriodError('unavailable', 'c-3')} onRetry={noop} />);
  assert.match(down, /periods-error/);
  assert.match(down, /Mã tra cứu: <code[^>]*>c-3</);
  assert.match(down, />Thử lại</);
});

test('compact period metadata pairs each value with its own label and keeps one action per period', () => {
  const out = html(<PeriodTable periods={[open, closed]} accountLabel={label} onAction={noop} />);
  assert.match(
    out,
    /<dt[^>]*>Tài khoản hãng<\/dt><dd[^>]*><span>GHN · Kho miền Bắc · …333333<\/span><details/
  );
  assert.match(out, /<dt[^>]*>Trạng thái<\/dt><dd[^>]*>(?:(?!<\/dd>)[^])*?Đang mở</);
  assert.match(out, /<dt[^>]*>Trạng thái<\/dt><dd[^>]*>(?:(?!<\/dd>)[^])*?Đã đóng</);
  assert.doesNotMatch(out, />33333333</);
  assert.match(out, /<dt[^>]*>Đóng lúc<\/dt><dd[^>]*>—<\/dd>/);
  assert.equal(out.match(/<button /g)?.length, 2);
});

test('AC-BAT-03-09: the close dialog confirms; an unknown outcome offers the same command again', () => {
  const first = body(open);
  assert.match(first, /Đóng kỳ đối soát 01\/11\/2026 – 30\/11\/2026/);
  assert.doesNotMatch(first, /<select|<textarea/);
  assert.match(first, />Đóng kỳ</);
  const unknown = body(open, { failure: new PeriodError('unavailable', null) });
  assert.match(unknown, /period-failure-unavailable/);
  assert.match(unknown, />Thử lại</);
  const already = body(open, { failure: new PeriodError('already-closed', 'c-4') });
  assert.match(already, /đã được đóng trước đó/);
  assert.match(already, /c-4/);
  assert.doesNotMatch(already, />Đóng kỳ<|>Thử lại</);
});

test('AC-BAT-03-10: reopen asks for a reason and note; errors name the field or the grant', () => {
  const out = body(closed);
  assert.match(out, /Mở lại kỳ đối soát/);
  assert.match(out, /<select/);
  assert.match(out, />Ngân hàng điều chỉnh</);
  assert.match(out, /<textarea/);
  const problem = body(closed, {
    note: 'a\nb',
    problem: 'Ghi chú: không được chứa ký tự điều khiển hoặc xuống dòng.',
  });
  assert.match(problem, /data-testid="period-problem"[^>]*>Ghi chú: /);
  assert.match(problem, /aria-invalid="true"/);
  const refused = body(closed, { failure: new PeriodError('forbidden', 'c-5') });
  assert.match(refused, /người duyệt tài chính/);
  assert.match(refused, />Mở lại kỳ</);
  assert.match(
    body(closed, { failure: new PeriodError('already-open', null) }),
    /đang mở, không cần mở lại/
  );
  assert.match(body(closed, { busy: true }), />Đang gửi…</);
});

test('account display uses a tail only when the names request failed', () => {
  assert.equal(label(open.carrier_account_id.toUpperCase()), 'GHN · Kho miền Bắc · …333333');
  assert.equal(label(USER), 'Tài khoản ngoài danh sách');
  assert.equal(carrierAccountLabels({ kind: 'loading' })(USER), 'Đang tải tên tài khoản…');
  assert.equal(
    carrierAccountLabels({ kind: 'failed', correlationId: null })(USER),
    'Tài khoản hãng · …222222'
  );
});

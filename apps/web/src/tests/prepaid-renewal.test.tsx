import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RenewalIntent } from '@shipde/contracts';
import {
  BillingRequestError,
  createSequence,
  keepSettled,
  pollFailure,
  qrFailure,
  RenewalCheckout,
  RenewalClosed,
  RenewalIntentStatus,
  RenewalSummary,
  requestBilling,
  settlePoll,
  watchesIntent,
} from '../features/billing-usage/RenewalPanel';

test('billing summary shows the Vietnam period, grace warning and settled receipt', () => {
  const period_start = '2026-11-30T17:00:00Z',
    period_end = '2026-12-31T17:00:00Z';
  const html = renderToStaticMarkup(
    <RenewalSummary
      overview={{
        pending: null,
        current: {
          plan_name: 'Gói thử',
          status: 'GRACE',
          paid_through: period_end,
          period_start,
          period_end,
        },
        history: [
          { id: 'receipt', payment_code: 'SDABCDEFGH', amount_vnd: 108000, paid_at: period_start },
        ],
      }}
    />
  );
  assert.match(html, /ân hạn/);
  assert.match(html, /108\.000 đ/);
  assert.match(html, /SDABCDEFGH/);
  assert.ok(
    html.includes(
      new Date(period_end).toLocaleString('vi-VN', {
        dateStyle: 'short',
        timeStyle: 'short',
        timeZone: 'Asia/Ho_Chi_Minh',
      })
    )
  );
});
test('new shop has an actionable empty billing state', () => {
  const html = renderToStaticMarkup(
    <RenewalSummary overview={{ current: null, pending: null, history: [] }} />
  );
  assert.match(html, /Chưa có gói trả trước/);
  assert.match(html, /Chưa ghi nhận khoản thanh toán/);
});

test('closed renewal (D10) surfaces RENEWAL_NOT_ACTIVE and shows a notice without a QR', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        error: { code: 'RENEWAL_NOT_ACTIVE', message: 'Chức năng gia hạn gói chưa mở.' },
        meta: { correlation_id: 'c' },
      }),
      { status: 409, headers: { 'content-type': 'application/json' } }
    )) as typeof fetch;
  const statuses: number[] = [];
  try {
    await assert.rejects(
      requestBilling('plans', 'token', undefined, undefined, (status) => statuses.push(status)),
      (err: unknown) =>
        err instanceof BillingRequestError &&
        err.status === 409 &&
        err.code === 'RENEWAL_NOT_ACTIVE'
    );
  } finally {
    globalThis.fetch = original;
  }
  assert.deepEqual(statuses, [409]);
  const html = renderToStaticMarkup(<RenewalClosed />);
  assert.match(html, /chưa mở/);
  assert.doesNotMatch(html, /<img|VietQR|Thanh toán<\/button>/);
});

test('D12: a poll answered RENEWAL_NOT_ACTIVE closes the checkout instead of retrying', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        error: { code: 'RENEWAL_NOT_ACTIVE', message: 'Chức năng gia hạn gói chưa mở.' },
        meta: { correlation_id: 'c' },
      }),
      { status: 409, headers: { 'content-type': 'application/json' } }
    )) as typeof fetch;
  let failure: unknown;
  try {
    await requestBilling('payment-intents/x', 'token', undefined, undefined, () => {}).catch(
      (err: unknown) => {
        failure = err;
      }
    );
  } finally {
    globalThis.fetch = original;
  }
  assert.equal(pollFailure(failure), 'closed');
  assert.equal(pollFailure(new BillingRequestError(409, 'CONFLICT')), 'retry');
  assert.equal(pollFailure(new BillingRequestError(503, null)), 'retry');
  assert.equal(pollFailure(new TypeError('network')), 'retry');
  // What the panel renders once closed: the notice, never the QR or bank details.
  const html = renderToStaticMarkup(<RenewalClosed />);
  assert.doesNotMatch(html, /<img|Số tài khoản|Nội dung chuyển khoản/);
});

test('D13: after the deadline the page keeps checking and never invites a second payment', () => {
  const intent = (status: RenewalIntent['status']): RenewalIntent => ({
    id: 'a0000000-0000-4000-8000-000000000001',
    payment_code: 'SDABCDEFGH',
    amount_vnd: 108000,
    expires_at: '2026-12-09T10:00:00Z',
    paid_at: null,
    status,
    bank: null,
  });
  assert.equal(watchesIntent('PENDING'), true);
  assert.equal(watchesIntent('CHECKING'), true);
  for (const done of ['PAID', 'EXPIRED', 'MISMATCH'] as const)
    assert.equal(watchesIntent(done), false);
  for (const html of [
    renderToStaticMarkup(<RenewalIntentStatus intent={intent('CHECKING')} />),
    renderToStaticMarkup(<RenewalIntentStatus intent={intent('PENDING')} deadlinePassed />),
  ]) {
    assert.match(html, /Đang kiểm tra kết quả giao dịch/);
    assert.match(html, /đừng chuyển lại/);
    assert.doesNotMatch(html, /tạo yêu cầu mới|<img|Số tài khoản/);
  }
  assert.match(
    renderToStaticMarkup(<RenewalIntentStatus intent={intent('EXPIRED')} />),
    /tạo yêu cầu mới/
  );
});

const bank = { bin: '000000', account: '00000001', name: 'SHOP TEST', qr_url: 'unused' };
const checkout = (
  status: RenewalIntent['status'],
  withBank = status === 'PENDING'
): RenewalIntent => ({
  id: 'a0000000-0000-4000-8000-000000000001',
  payment_code: 'SDABCDEFGH',
  amount_vnd: 108000,
  expires_at: '2026-12-09T10:00:00Z',
  paid_at: status === 'PAID' ? '2026-12-09T09:50:00Z' : null,
  status,
  bank: withBank ? bank : null,
});
const png = 'data:image/png;base64,iVBORw0KGgo=';
const view = (intent: RenewalIntent, qr: string, deadlinePassed = false) =>
  renderToStaticMarkup(
    <RenewalCheckout
      intent={intent}
      qr={qr}
      deadlinePassed={deadlinePassed}
      copy=""
      onCopy={() => {}}
      onReload={() => {}}
    />
  );
const manualPrompt = /chuyển khoản theo thông tin/;
const instructions = /<img|Số tài khoản|Nội dung chuyển khoản/;

test('D18: a refused QR (409 or any 4xx) closes or refreshes the checkout, never prompts a manual transfer', () => {
  assert.equal(qrFailure(new BillingRequestError(409, 'RENEWAL_NOT_ACTIVE')), 'closed');
  for (const err of [
    new BillingRequestError(409, 'CONFLICT'),
    new BillingRequestError(409, null),
    new BillingRequestError(404, 'RESOURCE_NOT_FOUND'),
    new BillingRequestError(400, 'VALIDATION_ERROR'),
    new BillingRequestError(429, null),
  ])
    assert.equal(qrFailure(err), 'refresh', String(err.status) + ' ' + err.code);
  // Only a network or image failure may fall back to manual transfer details.
  assert.equal(qrFailure(new BillingRequestError(503, 'SERVICE_UNAVAILABLE')), 'fallback');
  assert.equal(qrFailure(new BillingRequestError(500, null)), 'fallback');
  assert.equal(qrFailure(new TypeError('network')), 'fallback');
  const refused = view(checkout('PENDING'), 'refused');
  assert.doesNotMatch(refused, manualPrompt);
  assert.doesNotMatch(refused, instructions);
  assert.match(refused, /Tải lại thông tin/);
  // The fallback is shown only while the intent is confirmed PENDING and before the deadline.
  const fallback = view(checkout('PENDING'), 'failed');
  assert.match(fallback, manualPrompt);
  assert.match(fallback, /Số tài khoản/);
  assert.doesNotMatch(view(checkout('PENDING'), 'failed', true), manualPrompt);
  for (const status of ['CHECKING', 'PAID', 'REVIEW', 'MISMATCH', 'EXPIRED'] as const)
    assert.doesNotMatch(view(checkout(status, true), 'failed'), manualPrompt, status);
});

test('D19: a PAID poll removes the QR at once and a failed overview refresh never undoes it', async () => {
  const shown: RenewalIntent[] = [];
  // The overview request stalls: PAID is applied before it answers.
  settlePoll(
    checkout('PAID'),
    (i) => shown.push(i),
    () => new Promise(() => {})
  );
  assert.deepEqual(
    shown.map((i) => i.status),
    ['PAID']
  );
  // The overview request fails: nothing is reverted and nothing throws.
  let refreshed = 0;
  settlePoll(
    checkout('PAID'),
    (i) => shown.push(i),
    async () => {
      refreshed++;
      throw new Error('overview unavailable');
    }
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(refreshed, 1);
  assert.deepEqual(
    shown.map((i) => i.status),
    ['PAID', 'PAID']
  );
  // A still-open intent does not refresh the overview on every poll.
  settlePoll(
    checkout('PENDING'),
    (i) => shown.push(i),
    async () => {
      refreshed++;
    }
  );
  assert.equal(refreshed, 1);
  // What the page renders for the PAID result, even with a loaded QR: no transfer instructions.
  const html = view(checkout('PAID', true), png);
  assert.match(html, /Đã nhận thanh toán và gia hạn gói/);
  assert.doesNotMatch(html, instructions);
  assert.match(view(checkout('PENDING'), png), /<img/);
});

test('D17/D20: held payments have their own message and stop the checkout', () => {
  for (const status of ['REVIEW'] as const) {
    assert.equal(watchesIntent(status), false, status);
    const html = view(checkout(status, true), png);
    assert.doesNotMatch(html, instructions, status);
    assert.doesNotMatch(html, /Số tiền chưa khớp/, status);
    assert.match(html, /đừng chuyển/i, status);
  }
  assert.match(view(checkout('REVIEW'), ''), /đang (kiểm tra|đối soát)/);
  assert.match(view(checkout('MISMATCH'), ''), /Số tiền chưa khớp/);
});

test('D20: a reload answer overtaken by a PAID poll never restores the bank details', () => {
  const sequence = createSequence();
  // The reload starts first; the poll starts later and answers PAID first.
  const reload = sequence.next();
  const poll = sequence.next();
  assert.equal(sequence.accept(poll), true);
  let shown: RenewalIntent | null = checkout('PAID');
  // The older reload answer (still PENDING with bank details) is dropped.
  assert.equal(sequence.accept(reload), false);
  // Even an answer requested later that still reads PENDING for that intent cannot reopen it.
  const later = sequence.next();
  assert.equal(sequence.accept(later), true);
  shown = keepSettled(shown, checkout('PENDING'));
  assert.equal(shown?.status, 'PAID');
  assert.doesNotMatch(view(shown as RenewalIntent, png), instructions);
  // A different intent, or a settled answer, is applied normally.
  const other = { ...checkout('PENDING'), id: 'b0000000-0000-4000-8000-000000000002' };
  assert.equal(keepSettled(checkout('PAID'), other), other);
  assert.equal(keepSettled(checkout('PENDING'), checkout('PAID'))?.status, 'PAID');
  assert.equal(keepSettled(checkout('PAID'), null), null);
});

test('D21: a closure from the QR drops an earlier reload answer, so it cannot restore the checkout', () => {
  const sequence = createSequence();
  // The reload starts while the checkout is pending.
  const reload = sequence.next();
  // Its QR request then answers RENEWAL_NOT_ACTIVE: the page closes the checkout.
  assert.equal(qrFailure(new BillingRequestError(409, 'RENEWAL_NOT_ACTIVE')), 'closed');
  sequence.close();
  // The stale overview (still PENDING with bank details) arrives afterwards and is dropped.
  assert.equal(sequence.accept(reload), false);
  // A reload the shop starts after the closure is applied normally.
  assert.equal(sequence.accept(sequence.next()), true);
});

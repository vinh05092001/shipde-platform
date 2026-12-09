import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RenewalIntent, RenewalOverview } from '@shipde/contracts';
import {
  BillingRequestError,
  type CheckoutState,
  checkoutReducer,
  initialCheckout,
  isClosure,
  keepSettled,
  payableBank,
  RenewalCheckout,
  RenewalClosed,
  RenewalIntentStatus,
  RenewalSummary,
  requestBilling,
  settlePoll,
  shownQr,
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
  assert.equal(isClosure(failure), true);
  assert.equal(isClosure(new BillingRequestError(409, 'CONFLICT')), false);
  assert.equal(isClosure(new BillingRequestError(503, null)), false);
  assert.equal(isClosure(new TypeError('network')), false);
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
/** Renders what the panel shows for a state (D22: bank details only via payableBank). */
const render = (state: CheckoutState, deadlinePassed = false) =>
  state.intent
    ? renderToStaticMarkup(
        <RenewalCheckout
          intent={state.intent}
          bank={payableBank(state, deadlinePassed)}
          qr={shownQr(state)}
          deadlinePassed={deadlinePassed}
          copy=""
          onCopy={() => {}}
        />
      )
    : '';
/** The latest accepted answer is `intent`, with a QR fetched for it. */
const view = (intent: RenewalIntent, qr: string, deadlinePassed = false) =>
  render(
    {
      ...initialCheckout,
      applied: 1,
      gen: 1,
      intent,
      qr: qr ? { id: intent.id, gen: 1, src: qr } : null,
    },
    deadlinePassed
  );
const manualPrompt = /chuyển khoản theo thông tin|Chưa tải được VietQR/;
const instructions = /<img|Số tài khoản|Nội dung chuyển khoản/;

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

const overviewWith = (pending: RenewalIntent | null): RenewalOverview => ({
  current: null,
  pending,
  history: [],
});
const account = /00000001|Số tài khoản/;

test('D20/D22: a reload answer overtaken by a PAID poll never restores the bank details', () => {
  let state = checkoutReducer(initialCheckout, {
    type: 'loaded',
    ticket: 1,
    offers: [],
    overview: overviewWith(checkout('PENDING')),
  });
  assert.match(render(state), account);
  // The reload starts (ticket 2), a later poll (ticket 3) answers PAID first.
  state = checkoutReducer(state, { type: 'intent', ticket: 3, intent: checkout('PAID') });
  state = checkoutReducer(state, {
    type: 'loaded',
    ticket: 2,
    offers: [],
    overview: overviewWith(checkout('PENDING')),
  });
  assert.equal(state.intent?.status, 'PAID');
  assert.doesNotMatch(render(state), instructions);
  // Even a later answer that still reads PENDING for that intent cannot reopen it.
  assert.equal(keepSettled(checkout('PAID'), checkout('PENDING'))?.status, 'PAID');
  const other = { ...checkout('PENDING'), id: 'b0000000-0000-4000-8000-000000000002' };
  assert.equal(keepSettled(checkout('PAID'), other), other);
  assert.equal(keepSettled(checkout('PAID'), null), null);
});

test('D22 (finding 2): a /plans closure, then an earlier QR success, shows no account number', () => {
  let state = checkoutReducer(initialCheckout, {
    type: 'loaded',
    ticket: 1,
    offers: [],
    overview: overviewWith(checkout('PENDING')),
  });
  // The QR request starts (ticket 2), then a reload (ticket 3) whose /plans answers RENEWAL_NOT_ACTIVE
  // while its overview is still outstanding: the closure applies at once (ticket 4).
  assert.equal(isClosure(new BillingRequestError(409, 'RENEWAL_NOT_ACTIVE')), true);
  state = checkoutReducer(state, { type: 'failed', ticket: 4, closure: true });
  // The earlier QR success arrives, then the reload's overview, still PENDING with bank details.
  const id = checkout('PENDING').id;
  state = checkoutReducer(state, { type: 'qr', ticket: 2, id, gen: 1, src: png });
  state = checkoutReducer(state, {
    type: 'loaded',
    ticket: 3,
    offers: [],
    overview: overviewWith(checkout('PENDING')),
  });
  assert.equal(state.closed, true);
  assert.equal(state.intent, null);
  assert.equal(payableBank(state), null);
  assert.equal(shownQr(state), '');
  // Even forcing the stale intent back into view renders no instructions while closed.
  assert.doesNotMatch(render({ ...state, intent: checkout('PENDING') }), account);
});

test('D22 (finding 3): QR 409, reload, then a QR network error before the overview: nothing to pay', () => {
  let state = checkoutReducer(initialCheckout, {
    type: 'loaded',
    ticket: 1,
    offers: [],
    overview: overviewWith(checkout('PENDING')),
  });
  const id = checkout('PENDING').id;
  // QR (ticket 2) answers 409: bank details hidden, notice with Tải lại.
  state = checkoutReducer(state, { type: 'failed', ticket: 3, closure: false });
  assert.ok(state.notice);
  assert.doesNotMatch(render(state), account);
  // The shop reloads (ticket 4). A QR retry (ticket 5) hits a network error (ticket 6) first.
  state = checkoutReducer(state, { type: 'failed', ticket: 6, closure: false });
  // The reload's overview then arrives with the cached PENDING checkout: it is dropped.
  state = checkoutReducer(state, {
    type: 'loaded',
    ticket: 4,
    offers: [],
    overview: overviewWith(checkout('PENDING')),
  });
  state = checkoutReducer(state, { type: 'qr', ticket: 5, id, gen: 4, src: png });
  const html = render(state);
  assert.doesNotMatch(html, account);
  assert.doesNotMatch(html, manualPrompt);
  assert.ok(state.notice);
  // Only a reload started after the error, answering PENDING, shows the details again.
  state = checkoutReducer(state, {
    type: 'loaded',
    ticket: 7,
    offers: [],
    overview: overviewWith(checkout('PENDING')),
  });
  assert.equal(state.notice, '');
  assert.match(render(state), account);
});

test('D22: no endpoint error ever leaves bank details or a manual-transfer prompt', () => {
  const loaded = checkoutReducer(initialCheckout, {
    type: 'loaded',
    ticket: 1,
    offers: [],
    overview: overviewWith(checkout('PENDING')),
  });
  for (const closure of [false, true]) {
    const state = checkoutReducer(loaded, { type: 'failed', ticket: 2, closure });
    assert.doesNotMatch(render(state), account);
    assert.doesNotMatch(render(state), manualPrompt);
  }
  // The QR loading line never offers manual transfer.
  assert.doesNotMatch(view(checkout('PENDING'), ''), manualPrompt);
  // Only bank details from an accepted PENDING answer, before the deadline.
  assert.doesNotMatch(view(checkout('PENDING'), png, true), account);
  for (const status of ['CHECKING', 'PAID', 'REVIEW', 'MISMATCH', 'EXPIRED'] as const)
    assert.doesNotMatch(view(checkout(status, true), png), account, status);
});

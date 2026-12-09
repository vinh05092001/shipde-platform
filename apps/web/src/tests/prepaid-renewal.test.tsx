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

const pendingA = checkout('PENDING');
const A = pendingA.id;
const loadedAt = (
  state: CheckoutState,
  ticket: number,
  at: number,
  pending: RenewalIntent | null
) =>
  checkoutReducer(state, {
    type: 'loaded',
    ticket,
    at,
    offers: [],
    overview: overviewWith(pending),
  });
const start = () => loadedAt(initialCheckout, 1, 1, pendingA);

test('D20/D23: a reload answer overtaken by a PAID poll never restores the bank details', () => {
  let state = start();
  assert.match(render(state), account);
  // A poll starts (2), a reload starts (3); the poll answers PAID first (at 4).
  state = checkoutReducer(state, { type: 'intent', ticket: 2, at: 4, intent: checkout('PAID') });
  assert.equal(state.intent?.status, 'PAID');
  // The reload's older snapshot (PENDING with bank details) arrives afterwards.
  state = loadedAt(state, 3, 5, pendingA);
  assert.equal(state.intent?.status, 'PAID');
  assert.doesNotMatch(render(state), instructions);
  assert.equal(keepSettled(checkout('PAID'), checkout('PENDING'))?.status, 'PAID');
  const other = { ...checkout('PENDING'), id: 'b0000000-0000-4000-8000-000000000002' };
  assert.equal(keepSettled(checkout('PAID'), other), other);
  assert.equal(keepSettled(checkout('PAID'), null), null);
});

test('D23 (round 6, finding 1): poll start, reload PENDING with QR, poll PAID, overview pending null', () => {
  let state = start();
  // The poll starts (2). A reload (3) answers PENDING and its QR (4) is shown.
  state = loadedAt(state, 3, 4, pendingA);
  state = checkoutReducer(state, { type: 'qr', ticket: 5, id: A, gen: 3, src: png });
  assert.match(render(state), /<img/);
  assert.match(render(state), account);
  // The earlier poll answers PAID (older ticket, newer fact): applied, polling stops.
  state = checkoutReducer(state, { type: 'intent', ticket: 2, at: 6, intent: checkout('PAID') });
  assert.equal(watchesIntent(state.intent?.status), false);
  assert.doesNotMatch(render(state), account);
  assert.equal(shownQr(state), '');
  // The follow-up overview lists the payment and has nothing pending.
  state = checkoutReducer(state, {
    type: 'overview',
    ticket: 7,
    at: 8,
    overview: overviewWith(null),
  });
  const html = render(state);
  assert.doesNotMatch(html, account);
  assert.doesNotMatch(html, /<img/);
  assert.equal(shownQr(state), '');
  // A still-open checkout is dropped by an overview with nothing pending.
  const open = checkoutReducer(start(), {
    type: 'overview',
    ticket: 2,
    at: 3,
    overview: overviewWith(null),
  });
  assert.equal(open.intent, null);
});

test('D23 (round 6, finding 2): a held answer is never undone by a slower pre-hold reload', () => {
  for (const explicit of [false, true]) {
    let state = start();
    // A poll starts (2); a reload starts (3), the shop's own Tải lại in the second run.
    if (explicit) state = checkoutReducer(state, { type: 'reload', ticket: 3 });
    // The poll answers after the hold: still PENDING, but without bank details (at 4).
    state = checkoutReducer(state, {
      type: 'intent',
      ticket: 2,
      at: 4,
      intent: { ...pendingA, bank: null },
    });
    assert.doesNotMatch(render(state), account);
    // The reload's pre-hold snapshot (PENDING with bank details) then arrives.
    state = loadedAt(state, 3, 5, pendingA);
    assert.doesNotMatch(render(state), account, String(explicit));
    assert.equal(payableBank(state), null);
  }
  // A held overview hides a different open checkout as well.
  const held = { ...checkout('REVIEW'), id: 'b0000000-0000-4000-8000-000000000002' };
  const hidden = loadedAt(start(), 2, 3, held);
  assert.equal(hidden.intent?.status, 'REVIEW');
  assert.ok(A in hidden.unpayable);
});

test('D22 (finding 2): a /plans closure, then an earlier QR success, shows no account number', () => {
  let state = start();
  // The QR request starts (2); a reload starts (3) and its /plans closes renewal at once (at 4).
  assert.equal(isClosure(new BillingRequestError(409, 'RENEWAL_NOT_ACTIVE')), true);
  state = checkoutReducer(state, { type: 'failed', at: 4, closure: true });
  state = checkoutReducer(state, { type: 'qr', ticket: 2, id: A, gen: 1, src: png });
  state = loadedAt(state, 3, 5, pendingA);
  assert.equal(state.closed, true);
  assert.equal(payableBank(state), null);
  assert.equal(shownQr(state), '');
  assert.doesNotMatch(render({ ...state, intent: pendingA }), account);
});

test('D23 (P2): RENEWAL_NOT_ACTIVE on a page without a notice still shows one with Tải lại', () => {
  const state = checkoutReducer(initialCheckout, { type: 'failed', at: 1, closure: true });
  assert.equal(state.closed, true);
  assert.match(state.notice, /Tải lại/);
  // Only the shop's own reload, answered open, clears it.
  let reopened = checkoutReducer(state, { type: 'reload', ticket: 2 });
  reopened = loadedAt(reopened, 2, 3, pendingA);
  assert.equal(reopened.closed, false);
  assert.equal(reopened.notice, '');
  // A reload that was not the shop's own does not.
  assert.equal(loadedAt(state, 2, 3, pendingA).closed, true);
});

test('D22/D23 (finding 3): QR 409, reload, then a QR network error before the overview: nothing to pay', () => {
  let state = start();
  // QR (2) answers 409 (at 3): bank details hidden, notice with Tải lại.
  state = checkoutReducer(state, { type: 'failed', at: 3, closure: false });
  assert.match(state.notice, /Tải lại/);
  assert.doesNotMatch(render(state), account);
  // The shop presses Tải lại (4). A QR retry (5) hits a network error first (at 6).
  state = checkoutReducer(state, { type: 'reload', ticket: 4 });
  state = checkoutReducer(state, { type: 'failed', at: 6, closure: false });
  state = loadedAt(state, 4, 7, pendingA);
  state = checkoutReducer(state, { type: 'qr', ticket: 5, id: A, gen: 4, src: png });
  const html = render(state);
  assert.doesNotMatch(html, account);
  assert.doesNotMatch(html, manualPrompt);
  assert.ok(state.notice);
  // A later Tải lại (8), answered PENDING, shows the details again.
  state = checkoutReducer(state, { type: 'reload', ticket: 8 });
  state = loadedAt(state, 8, 9, pendingA);
  assert.equal(state.notice, '');
  assert.match(render(state), account);
});

test('D22: no endpoint error ever leaves bank details or a manual-transfer prompt', () => {
  const loaded = start();
  for (const closure of [false, true]) {
    const state = checkoutReducer(loaded, { type: 'failed', at: 2, closure });
    assert.doesNotMatch(render(state), account);
    assert.doesNotMatch(render(state), manualPrompt);
    assert.ok(state.notice);
  }
  assert.doesNotMatch(view(checkout('PENDING'), ''), manualPrompt);
  assert.doesNotMatch(view(checkout('PENDING'), png, true), account);
  for (const status of ['CHECKING', 'PAID', 'REVIEW', 'MISMATCH', 'EXPIRED'] as const)
    assert.doesNotMatch(view(checkout(status, true), png), account, status);
});

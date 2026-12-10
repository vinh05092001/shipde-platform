import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RenewalIntent, RenewalOverview } from '@shipde/contracts';
import {
  BillingRequestError,
  type CheckoutState,
  createRefusal,
  checkoutReducer,
  initialCheckout,
  isClosure,
  keepSettled,
  payableBank,
  RenewalCheckout,
  RenewalController,
  RenewalClosed,
  RenewalIntentStatus,
  RenewalSummary,
  requestBilling,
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
      intent,
      qr: qr ? { id: intent.id, src: qr } : null,
    },
    deadlinePassed
  );
const manualPrompt = /chuyển khoản theo thông tin|Chưa tải được VietQR/;
const instructions = /<img|Số tài khoản|Nội dung chuyển khoản/;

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
const loaded = (pending: RenewalIntent | null, explicit = false) =>
  checkoutReducer(initialCheckout, {
    type: 'loaded',
    explicit,
    offers: [],
    overview: overviewWith(pending),
  });

type Reply = {
  status?: number;
  body?: unknown;
  code?: string;
  message?: string;
  wait?: Promise<void>;
  /** Simulates network loss: the request throws before any answer. */
  network?: boolean;
};
/**
 * An instrumented fetch for RenewalController: it fails the test if a request starts while another
 * one is in flight (D24) and answers each path from `routes`, optionally after `wait`.
 */
function serialApi(routes: Record<string, Reply | (() => Reply)>) {
  let inFlight = 0;
  const overlaps: string[] = [];
  const calls: string[] = [];
  const request = async <T,>(path: string, price?: string): Promise<T> => {
    calls.push(path);
    if (inFlight > 0) overlaps.push(path);
    inFlight++;
    const original = globalThis.fetch;
    try {
      const route = routes[path];
      if (!route) throw new Error('Unexpected route ' + path);
      const reply = typeof route === 'function' ? route() : route;
      if (reply.wait) await reply.wait;
      if (reply.network) throw new TypeError('Failed to fetch');
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify(
            reply.code
              ? {
                  error: { code: reply.code, message: reply.message ?? 'x' },
                  meta: { correlation_id: 'c' },
                }
              : { data: reply.body }
          ),
          { status: reply.status ?? 200, headers: { 'content-type': 'application/json' } }
        )) as typeof fetch;
      return await requestBilling<T>(path, 'token', undefined, price, () => {});
    } finally {
      globalThis.fetch = original;
      inFlight--;
    }
  };
  return { request, overlaps, calls };
}
const gate = () => {
  let open = () => {};
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const offer = {
  id: 'basic-1',
  plan_name: 'Gói thử',
  term_months: 1,
  net_vnd: 100000,
  vat_treatment: 'VAT8',
  amount_vnd: 108000,
};

test('D24: a settled checkout refuses a create until the refresh is applied; one request at a time', async () => {
  const pendingB = { ...checkout('PENDING'), id: 'b0000000-0000-4000-8000-000000000002' };
  const refresh = gate();
  let paid = false;
  const api = serialApi({
    subscription: () =>
      paid ? { body: overviewWith(null), wait: refresh.wait } : { body: overviewWith(pendingA) },
    plans: { body: [offer] },
    ['payment-intents/' + A + '/qr']: { body: png },
    ['payment-intents/' + A]: () => {
      paid = true;
      return { body: checkout('PAID') };
    },
    'payment-intents': { body: pendingB, status: 201 },
  });
  const c = new RenewalController(api.request);
  assert.equal(await c.load(), true);
  assert.match(render(c.snapshot.state), account);
  // The poll answers PAID and the overview refresh is slow. Everything else is refused meanwhile.
  const polling = c.poll();
  await tick();
  await tick();
  assert.equal(c.snapshot.busy, true);
  assert.equal(c.snapshot.state.intent?.status, 'PAID');
  assert.doesNotMatch(render(c.snapshot.state), account);
  assert.equal(await c.create(offer.id), false);
  assert.equal(await c.load(true), false);
  assert.equal(await c.poll(), false);
  refresh.open();
  assert.equal(await polling, true);
  assert.doesNotMatch(render(c.snapshot.state), account);
  assert.deepEqual(api.overlaps, []);
  assert.ok(!api.calls.includes('payment-intents'));
});

test('D24: a slow /plans after a hold cannot let a create show an account', async () => {
  const held = { ...checkout('REVIEW'), id: 'c0000000-0000-4000-8000-000000000003' };
  const plans = gate();
  const api = serialApi({
    subscription: { body: overviewWith(held) },
    plans: { body: [offer], wait: plans.wait },
    'payment-intents': { body: pendingA, status: 201 },
    ['payment-intents/' + A + '/qr']: { body: png },
  });
  const c = new RenewalController(api.request);
  const loading = c.load();
  await tick();
  assert.equal(await c.create(offer.id), false);
  plans.open();
  await loading;
  assert.equal(c.snapshot.state.intent?.status, 'REVIEW');
  assert.doesNotMatch(render(c.snapshot.state), account);
  assert.deepEqual(api.overlaps, []);
  assert.ok(!api.calls.includes('payment-intents'));
});

test('D24: a failed post-settlement refresh shows the notice and stops all background requests', async () => {
  let paid = false;
  const api = serialApi({
    subscription: () =>
      paid ? { status: 503, code: 'SERVICE_UNAVAILABLE' } : { body: overviewWith(pendingA) },
    plans: { body: [offer] },
    ['payment-intents/' + A + '/qr']: { body: png },
    ['payment-intents/' + A]: () => {
      paid = true;
      return { body: checkout('PAID') };
    },
  });
  const c = new RenewalController(api.request);
  await c.load();
  await c.poll();
  const state = c.snapshot.state;
  assert.match(state.notice, /Tải lại/);
  assert.doesNotMatch(render(state), account);
  // No poll runs after the error; only the shop's own reload goes forward.
  const before = api.calls.length;
  assert.equal(await c.poll(), false);
  assert.equal(api.calls.length, before);
  assert.deepEqual(api.overlaps, []);
});

test('D24: closure from /plans, held money and a QR error leave no account; only Tải lại reopens', async () => {
  let closed = true;
  const api = serialApi({
    subscription: { body: overviewWith(pendingA) },
    plans: () => (closed ? { status: 409, code: 'RENEWAL_NOT_ACTIVE' } : { body: [offer] }),
    ['payment-intents/' + A + '/qr']: { status: 409, code: 'CONFLICT' },
  });
  const c = new RenewalController(api.request);
  await c.load();
  assert.equal(c.snapshot.state.closed, true);
  assert.match(c.snapshot.state.notice, /Tải lại/);
  assert.doesNotMatch(render(c.snapshot.state), account);
  closed = false;
  // Reopened, the QR answers 409: the account is hidden behind the notice, never a fallback.
  await c.load(true);
  assert.equal(c.snapshot.state.closed, false);
  assert.ok(c.snapshot.state.notice);
  assert.doesNotMatch(render(c.snapshot.state), account);
  assert.doesNotMatch(render(c.snapshot.state), manualPrompt);
  assert.deepEqual(api.overlaps, []);
});

test('D23 marks: PAID, held or closed answers leave no account, and only an explicit reload clears them', () => {
  let state = loaded(pendingA);
  assert.match(render(state), account);
  state = checkoutReducer(state, { type: 'intent', intent: checkout('PAID') });
  assert.doesNotMatch(render(state), account);
  // A later PENDING copy of the same intent cannot reopen it (defence in depth).
  state = checkoutReducer(state, { type: 'intent', intent: pendingA });
  assert.doesNotMatch(render(state), account);
  // An overview with nothing pending keeps the PAID result, and drops a still-open checkout.
  assert.equal(
    checkoutReducer(state, { type: 'overview', overview: overviewWith(null) }).intent?.status,
    'PAID'
  );
  assert.equal(
    checkoutReducer(loaded(pendingA), { type: 'overview', overview: overviewWith(null) }).intent,
    null
  );
  // A held answer (bank null) marks the intent; a non-explicit reload cannot clear the mark.
  let held = checkoutReducer(loaded(pendingA), {
    type: 'intent',
    intent: { ...pendingA, bank: null },
  });
  held = checkoutReducer(held, {
    type: 'loaded',
    explicit: false,
    offers: [],
    overview: overviewWith(pendingA),
  });
  assert.doesNotMatch(render(held), account);
  held = checkoutReducer(held, {
    type: 'loaded',
    explicit: true,
    offers: [],
    overview: overviewWith(pendingA),
  });
  assert.match(render(held), account);
  // Closure and errors.
  for (const closure of [false, true]) {
    const failed = checkoutReducer(loaded(pendingA), { type: 'failed', closure });
    assert.doesNotMatch(render(failed), account);
    assert.doesNotMatch(render(failed), manualPrompt);
    assert.match(failed.notice, /Tải lại/);
  }
  // A QR answer for a marked or unshown intent is ignored.
  const marked = checkoutReducer(loaded(pendingA), { type: 'intent', intent: checkout('PAID') });
  assert.equal(shownQr(checkoutReducer(marked, { type: 'qr', id: A, src: png })), '');
  assert.equal(payableBank(marked), null);
  assert.equal(keepSettled(checkout('PAID'), checkout('PENDING'))?.status, 'PAID');
  assert.doesNotMatch(view(checkout('PENDING'), ''), manualPrompt);
  assert.doesNotMatch(view(checkout('PENDING'), png, true), account);
  for (const status of ['CHECKING', 'PAID', 'REVIEW', 'MISMATCH', 'EXPIRED'] as const)
    assert.doesNotMatch(view(checkout(status, true), png), account, status);
  assert.ok(isClosure(new BillingRequestError(409, 'RENEWAL_NOT_ACTIVE')));
});

test('QA 09/12: a create the API refuses (503 no receiving account) shows its message, not "unknown"', async () => {
  const unknown = /Chưa xác định được yêu cầu thanh toán/;
  const refusedApi = serialApi({
    subscription: { body: overviewWith(null) },
    plans: { body: [offer] },
    'payment-intents': {
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
      message: 'Chưa cấu hình tài khoản nhận tiền',
    },
  });
  const c = new RenewalController(refusedApi.request);
  await c.load();
  assert.equal(await c.create(offer.id), true);
  const notice = c.snapshot.state.notice;
  assert.match(notice, /Không tạo được yêu cầu thanh toán: Chưa cấu hình tài khoản nhận tiền\./);
  assert.doesNotMatch(notice, unknown);
  assert.doesNotMatch(render(c.snapshot.state), account);
  assert.deepEqual(refusedApi.overlaps, []);

  // A 4xx with the envelope is a refusal too; RENEWAL_NOT_ACTIVE stays the closure notice.
  const conflict = new BillingRequestError(409, 'CONFLICT', 'Giao dịch không còn phù hợp');
  assert.match(createRefusal(conflict) ?? '', /Giao dịch không còn phù hợp/);
  // Unknown outcomes: no envelope, a timeout, another 5xx.
  assert.equal(createRefusal(new BillingRequestError(503, null, null)), null);
  assert.equal(createRefusal(new BillingRequestError(408, 'TIMEOUT', 'Hết thời gian')), null);
  assert.equal(createRefusal(new BillingRequestError(500, 'INTERNAL_ERROR', 'Lỗi')), null);
  assert.equal(createRefusal(new BillingRequestError(502, 'BAD_GATEWAY', 'Lỗi')), null);
  assert.equal(createRefusal(new TypeError('Failed to fetch')), null);

  // Network loss on the create keeps the "unknown" notice and its reload instruction.
  const lostApi = serialApi({
    subscription: { body: overviewWith(null) },
    plans: { body: [offer] },
    'payment-intents': { network: true },
  });
  const lost = new RenewalController(lostApi.request);
  await lost.load();
  await lost.create(offer.id);
  assert.match(lost.snapshot.state.notice, unknown);

  // A QR failure after a created checkout is not worded as a refused create.
  const qrApi = serialApi({
    subscription: { body: overviewWith(null) },
    plans: { body: [offer] },
    'payment-intents': { body: pendingA, status: 201 },
    ['payment-intents/' + A + '/qr']: {
      status: 503,
      code: 'SERVICE_UNAVAILABLE',
      message: 'Chưa tải được mã VietQR',
    },
  });
  const qr = new RenewalController(qrApi.request);
  await qr.load();
  await qr.create(offer.id);
  assert.doesNotMatch(qr.snapshot.state.notice, /Không tạo được/);
  assert.doesNotMatch(render(qr.snapshot.state), account);
});

test('a held renewal observes the recorded refund, hides bank instructions and stops polling', async () => {
  const held: RenewalIntent = {
    id: 'held',
    status: 'REVIEW',
    amount_vnd: 108000,
    expires_at: '2026-12-10T12:00:00.000Z',
    paid_at: null,
    payment_code: 'SDABCDEFGH',
    bank: null,
  };
  const refunded: RenewalIntent = { ...held, status: 'EXPIRED', refunded: true };
  let resolved = false;
  const requests: string[] = [];
  const controller = new RenewalController(async <T,>(path: string): Promise<T> => {
    requests.push(path);
    if (path === 'subscription')
      return { pending: resolved ? null : held, current: null, history: [] } as T;
    if (path === 'plans') return [] as T;
    assert.equal(path, 'payment-intents/held');
    return (resolved ? refunded : held) as T;
  });
  await controller.load();
  await controller.poll();
  assert.equal(controller.snapshot.state.intent?.status, 'REVIEW');
  resolved = true;
  await controller.poll();
  assert.deepEqual(requests, [
    'subscription',
    'plans',
    'payment-intents/held',
    'payment-intents/held',
    'subscription',
  ]);
  assert.equal(controller.snapshot.state.overview?.pending, null);
  assert.equal(controller.snapshot.state.intent?.refunded, true);
  assert.equal(payableBank(controller.snapshot.state), null);
  assert.equal(await controller.poll(), false);
  assert.match(renderToStaticMarkup(<RenewalIntentStatus intent={refunded} />), /đã được hoàn/);
});

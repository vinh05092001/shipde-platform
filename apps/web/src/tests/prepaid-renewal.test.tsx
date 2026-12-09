import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { RenewalIntent } from '@shipde/contracts';
import {
  BillingRequestError,
  pollFailure,
  RenewalClosed,
  RenewalIntentStatus,
  RenewalSummary,
  requestBilling,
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

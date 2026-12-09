import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  BillingRequestError,
  RenewalClosed,
  RenewalSummary,
  requestBilling,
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

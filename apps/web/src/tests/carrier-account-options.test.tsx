import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  CarrierAccountField,
  type AccountOptionsState,
} from '@/features/carriers/accounts/CarrierAccountPicker';
import {
  decodeAccountOptions,
  isAccountOption,
  listAccountOptions,
  sharedAccountOptions,
} from '@/features/carriers/accounts/options-api';
import { namesState } from '@/features/settlement-policies/DraftFields';

// The safe carrier account options read (GET /api/v1/carrier-accounts/options) and its picker.
const A = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAA1234';
const W = '99999999-9999-4999-8999-999999999999';
const row = (over: Record<string, unknown> = {}) => ({
  id: A,
  carrier_code: 'GHN',
  alias: 'Kho Hà Nội',
  environment: 'production',
  permission_profile: 'ACTION',
  status: 'ACTIVE',
  warehouse_id: null,
  ...over,
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
function answer(status: number, body: unknown, seen: string[] = []) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    seen.push(String(input));
    seen.push(String((init?.headers as Record<string, string>)?.Authorization));
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
}

test('a contract row decodes; ids are lower-cased', () => {
  assert.ok(isAccountOption(row()));
  assert.ok(isAccountOption(row({ warehouse_id: W, environment: 'sandbox' })));
  assert.deepEqual(decodeAccountOptions([row(), row({ id: W, carrier_code: 'JT' })]), [
    { ...row(), id: A.toLowerCase() },
    { ...row({ id: W, carrier_code: 'JT' }) },
  ]);
  assert.deepEqual(decodeAccountOptions([]), []);
});

test('malformed rows, or rows with fields beyond the contract, refuse the whole list', () => {
  const { alias: _alias, ...missing } = row();
  for (const bad of [
    null,
    'x',
    [1, 2],
    missing,
    row({ id: 'acc-1' }),
    row({ carrier_code: 'DHL' }),
    row({ alias: null }),
    row({ environment: 'staging' }),
    row({ permission_profile: 'ADMIN' }),
    row({ status: 1 }),
    row({ warehouse_id: 'w-1' }),
    row({ token: 'secret' }),
    row({ credentials: { api_key: 'x' } }),
  ]) {
    assert.equal(isAccountOption(bad), false, JSON.stringify(bad));
    assert.equal(decodeAccountOptions([row(), bad]), null, JSON.stringify(bad));
  }
  assert.equal(decodeAccountOptions({ data: [row()] }), null);
});

test('listAccountOptions reads the options path with the bearer token', async () => {
  const seen: string[] = [];
  answer(200, { data: [row()], meta: { correlation_id: 'corr-1', page: 1, page_size: 200 } }, seen);
  const result = await listAccountOptions('tok');
  assert.equal(result.kind, 'ok');
  assert.equal(result.correlationId, 'corr-1');
  assert.match(seen[0], /\/api\/v1\/carrier-accounts\/options\?page=1&page_size=200$/);
  assert.equal(seen[1], 'Bearer tok');
});

test('listAccountOptions maps 401, 403, 5xx, bad envelopes and network loss', async () => {
  const error = (code: string) => ({
    error: { code, message: 'server text', retryable: false, next_action: 'x' },
    meta: { correlation_id: 'corr-9' },
  });
  answer(401, error('SESSION_INVALID'));
  assert.deepEqual(await listAccountOptions('t'), { kind: 'expired', correlationId: 'corr-9' });
  answer(403, error('FORBIDDEN'));
  assert.deepEqual(await listAccountOptions('t'), { kind: 'forbidden', correlationId: 'corr-9' });
  answer(503, error('SERVICE_UNAVAILABLE'));
  assert.deepEqual(await listAccountOptions('t'), { kind: 'failed', correlationId: 'corr-9' });
  answer(200, { data: [row({ secret: 'x' })], meta: { correlation_id: 'corr-2' } });
  assert.deepEqual(await listAccountOptions('t'), { kind: 'failed', correlationId: 'corr-2' });
  answer(200, { data: [row()] });
  assert.equal((await listAccountOptions('t')).kind, 'failed');
  globalThis.fetch = (async () => {
    throw new TypeError('network');
  }) as typeof fetch;
  assert.deepEqual(await listAccountOptions('t'), { kind: 'failed', correlationId: null });
});

test('pickers on one screen share one request while it is in flight', async () => {
  const seen: string[] = [];
  answer(200, { data: [], meta: { correlation_id: 'c' } }, seen);
  const [a, b] = await Promise.all([sharedAccountOptions('t'), sharedAccountOptions('t')]);
  assert.equal(a, b);
  assert.equal(seen.length, 2, 'one fetch (url + auth header)');
  await sharedAccountOptions('t');
  assert.equal(seen.length, 4, 'a settled answer is not reused');
});

const render = (
  state: AccountOptionsState,
  props: Partial<{ value: string; label: string }> = {}
) =>
  renderToStaticMarkup(
    <CarrierAccountField state={state} id="acct" value="" onChange={() => {}} {...props} />
  );

test('loaded: a select of carrier · alias · id tail; an id set elsewhere stays shown', () => {
  const state: AccountOptionsState = {
    kind: 'ok',
    options: [{ id: A.toLowerCase(), label: 'GHN · Kho Hà Nội · …aa1234' }],
  };
  const html = render(state, { label: 'Tài khoản hãng' });
  assert.match(html, /<label for="acct"[^>]*>Tài khoản hãng<\/label>/);
  assert.match(html, /<select[^>]*id="acct"/);
  assert.match(html, /GHN · Kho Hà Nội · …aa1234/);
  assert.match(html, /Chọn tài khoản/);
  assert.doesNotMatch(html, /<input/);
  assert.match(render(state, { value: W }), new RegExp(`<option value="${W}"[^>]*>${W}<`));
});

test('empty: says nothing is in scope', () => {
  const html = render({ kind: 'ok', options: [] });
  assert.match(html, /Chưa có tài khoản hãng nào trong phạm vi của bạn/);
  assert.match(html, /<select[^>]*disabled/);
});

test('failed and forbidden: a reason with the reference, then the typed UUID input', () => {
  const failed = render({ kind: 'failed', correlationId: 'corr-7' }, { value: A });
  assert.match(failed, /Không tải được danh sách tài khoản hãng \(mã tham chiếu corr-7\)/);
  assert.match(failed, /Nhập mã tài khoản hãng \(UUID\) bên dưới/);
  assert.match(failed, /role="alert"/);
  assert.match(failed, new RegExp(`<input[^>]*id="acct"[^>]*value="${A}"`));
  assert.doesNotMatch(failed, /<select/);
  const forbidden = render({ kind: 'forbidden', correlationId: null });
  assert.match(forbidden, /Bạn không có quyền xem danh sách tài khoản hãng\. Nhập mã/);
  assert.match(forbidden, /<input/);
  assert.match(render({ kind: 'expired', correlationId: null }), /Phiên đăng nhập đã hết hạn/);
});

test('loading: a disabled select, no typed input yet', () => {
  const html = render({ kind: 'loading' });
  assert.match(html, /Đang tải tài khoản hãng/);
  assert.match(html, /<select[^>]*disabled/);
});

test('settlement names feed the picker: loaded, failed (with reference) or loading', () => {
  const names = [{ id: 'x', label: 'y' }];
  assert.deepEqual(namesState(names, null), { kind: 'ok', options: names });
  assert.deepEqual(namesState(null, { forbidden: true, correlationId: 'c' }), {
    kind: 'forbidden',
    correlationId: 'c',
  });
  assert.deepEqual(namesState(null, { forbidden: false, correlationId: null }), {
    kind: 'failed',
    correlationId: null,
  });
  assert.deepEqual(namesState(null, null), { kind: 'loading' });
});

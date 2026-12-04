import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { IssueError } from '@/features/return-issues/issue-cases-api';
import {
  decodeLookup,
  isWaybillInput,
  lookupReturn,
} from '@/features/return-issues/return-lookup-api';
import { errorBody, OTHER_RETURN, RETURN_ID, SERVER_TEXT } from './return-issue-fixtures';

// FEAT-RET-06 Slice B2, AC-RET-06-20: find a return by its waybill on the issue step.
const sent: string[] = [];
const realFetch = globalThis.fetch;
const signal = () => new AbortController().signal;

const lookupBody = (data: object = {}, top: object = {}) => ({
  success: true,
  data: {
    return_id: RETURN_ID,
    waybill: 'GHN123456',
    received_at: '2026-12-04T03:00:00Z',
    ...data,
  },
  meta: { correlation_id: 'corr-lookup' },
  ...top,
});

function answer(status: number, body: unknown, headers: Record<string, string> = {}) {
  globalThis.fetch = (async (url: string) => {
    sent.push(url);
    return new Response(JSON.stringify(body), { status, headers });
  }) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  sent.length = 0;
});

test('a published answer finds the return; the waybill is sent as typed and matched upper-case', async () => {
  answer(200, lookupBody());
  const found = await lookupReturn('tok-1', 'ghn123456', signal());
  assert.deepEqual(found, {
    returnId: RETURN_ID,
    waybill: 'GHN123456',
    received: true,
    correlationId: 'corr-lookup',
  });
  assert.match(sent[0], /\/api\/v1\/returns\/issue-lookup\?waybill=ghn123456$/);
  const waiting = decodeLookup(lookupBody({ received_at: null }), 'GHN123456');
  assert.equal(waiting?.received, false);
});

test('an off-contract lookup answer is refused whole', () => {
  const off = [
    lookupBody({ extra: 1 }),
    lookupBody({}, { extra: 1 }),
    lookupBody({ waybill: 'GHN999999' }),
    lookupBody({ return_id: 'not-a-uuid' }),
    lookupBody({ received_at: 'yesterday' }),
    { ...lookupBody(), success: false },
    { ...lookupBody(), meta: {} },
  ];
  for (const body of off) assert.equal(decodeLookup(body, 'GHN123456'), null);
  assert.ok(decodeLookup(lookupBody({ return_id: OTHER_RETURN }), 'GHN123456'));
});

test('lookup failures map to one kind each; server text never reaches the error', async () => {
  const cases: [number, unknown, string][] = [
    [401, errorBody('SESSION_INVALID'), 'session'],
    [403, errorBody('SCOPE_FORBIDDEN'), 'forbidden'],
    [404, errorBody('RETURN_NOT_FOUND'), 'not_found'],
    [400, errorBody('VALIDATION_ERROR'), 'rejected'],
    [503, errorBody('SERVICE_UNAVAILABLE'), 'unavailable'],
    [200, lookupBody({ waybill: 'OTHER' }), 'unavailable'],
  ];
  for (const [status, body, kind] of cases) {
    answer(status, body, { 'x-correlation-id': 'corr-head' });
    const error = await lookupReturn('tok-1', 'GHN123456', signal()).catch((e: unknown) => e);
    assert.ok(error instanceof IssueError);
    assert.equal(error.kind, kind, `status ${status}`);
    assert.ok(!JSON.stringify(error).includes(SERVER_TEXT) && !error.message.includes(SERVER_TEXT));
  }
  globalThis.fetch = (async () => {
    throw new TypeError('network down');
  }) as unknown as typeof fetch;
  const lost = await lookupReturn('tok-1', 'GHN123456', signal()).catch((e: unknown) => e);
  assert.equal((lost as IssueError).kind, 'unavailable');
});

test('only a waybill-shaped value may be looked up', () => {
  for (const ok of ['GHN123456', 'ghn-ret_01', 'A'.repeat(128)]) assert.ok(isWaybillInput(ok));
  for (const bad of ['', 'GHN 123', 'A'.repeat(129), 'mã-đơn', 'GHN\t1'])
    assert.ok(!isWaybillInput(bad), bad);
});

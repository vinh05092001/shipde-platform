import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { nextEvent, pageIntact, sealEvent } from './custody-chain';
import { declaresBody, registerReturnCustodyHttp, rewriteCustodyPath } from './custody-http';
import { bodyRejected, custodyQuery, handoverBody, handoverKey, returnId } from './custody-input';
import { ReturnCustodyFilter } from './custody.filter';

const M = '00000000-0000-4000-8000-00000000000a';
const R = '00000000-0000-4000-8000-0000000000f1';
const U = '00000000-0000-4000-8000-000000000101';
const at = new Date('2026-12-05T06:00:00.123Z');
const base = {
  merchant_id: M,
  return_record_id: R,
  actor_user_id: U,
  from_user_id: null,
  to_user_id: null,
  occurred_at: at,
};

function chain(n: number) {
  const rows: any[] = [];
  for (let i = 0; i < n; i++) {
    rows.push({ ...nextEvent(rows[i - 1] ?? null, { ...base, event_type: 'ACCESS' }) });
  }
  return rows.reverse(); // newest first, as the page is read
}

test('AC-RET-05-08 D4 each event seals its fields and its predecessor', () => {
  const [second, first] = chain(2);
  assert.equal(first.seq, 1);
  assert.equal(first.prev_hash, null);
  assert.match(first.event_hash, /^[0-9a-f]{64}$/);
  assert.equal(second.seq, 2);
  assert.equal(second.prev_hash, first.event_hash);
  assert.equal(sealEvent(second), second.event_hash);
  assert.notEqual(sealEvent({ ...second, to_user_id: U }), second.event_hash);
  assert.notEqual(
    sealEvent({ ...second, occurred_at: new Date(at.getTime() + 1) }),
    second.event_hash
  );
});

test('AC-RET-05-08 a page is intact only with valid seals, consecutive numbers and links', () => {
  const rows = chain(4);
  assert.equal(pageIntact(rows, null), true);
  // Page 1 of size 2 is checked against the event just older than it.
  assert.equal(pageIntact(rows.slice(0, 2), rows[2]), true);
  // The oldest event of the last page must be seq 1.
  assert.equal(pageIntact(rows.slice(0, 2), null), false);
  // A removed event leaves a gap.
  assert.equal(pageIntact([rows[0], rows[2], rows[3]], null), false);
  // A rewritten event no longer matches its own seal.
  assert.equal(pageIntact([{ ...rows[0], actor_user_id: M }, ...rows.slice(1)], null), false);
  assert.equal(pageIntact([], null), true);
});

function rejectsField(fn: () => unknown, status: number, field?: string) {
  assert.throws(fn, (e: unknown) => {
    assert.ok(e instanceof CanonicalApiException);
    assert.equal(e.getStatus(), status);
    const body = e.getResponse() as any;
    if (field) assert.equal(body.error.fields[0].field, field);
    assert.ok(!JSON.stringify(body).includes('secret-value'));
    return true;
  });
}

test('AC-RET-05-04 inputs: UUID path id, closed query, closed body and a bounded key', () => {
  assert.equal(returnId(R.toUpperCase()), R);
  for (const bad of ['invalid', `${R}x`, ['a'], undefined]) rejectsField(() => returnId(bad), 404);
  assert.deepEqual(custodyQuery({ page: '2', page_size: '200' }), { page: 2, page_size: 200 });
  assert.deepEqual(custodyQuery({ as_of_seq: '2147483647' }), {
    page: 1,
    page_size: 50,
    as_of_seq: 2147483647,
  });
  for (const bad of ['0', '2147483648', '1.5', '01', ['1', '2']])
    rejectsField(() => custodyQuery({ as_of_seq: bad }), 400, 'as_of_seq');
  rejectsField(() => custodyQuery({ 'secret-value': '1' }), 400, 'query');
  rejectsField(() => custodyQuery({ page: ['1', '2'] }), 400, 'page');
  rejectsField(() => custodyQuery({ page_size: '201' }), 400, 'page_size');
  rejectsField(() => custodyQuery({ page: '0' }), 400, 'page');
  assert.deepEqual(handoverBody({ to_user_id: U.toUpperCase() }), { to_user_id: U });
  rejectsField(() => handoverBody(undefined), 400, 'body');
  rejectsField(() => handoverBody([U]), 400, 'body');
  rejectsField(() => handoverBody({ to_user_id: U, note: 'secret-value' }), 400, 'body');
  rejectsField(() => handoverBody({}), 400, 'to_user_id');
  rejectsField(() => handoverBody({ to_user_id: 'secret-value' }), 400, 'to_user_id');
  assert.equal(handoverKey('k'.repeat(16)), 'k'.repeat(16));
  // Length counts code points: 128 emoji are 256 UTF-16 units and still fit.
  assert.equal(handoverKey('😀'.repeat(128)), '😀'.repeat(128));
  for (const bad of ['k'.repeat(15), 'k'.repeat(129), ' '.repeat(20), 42, undefined])
    rejectsField(() => handoverKey(bad), 400, 'Idempotency-Key');
});

test('AC-RET-05-09 D6 an undecodable return id becomes a fixed unknown id', () => {
  const path = `/api/v1/returns/%FF/custody`;
  assert.equal(rewriteCustodyPath(path), '/api/v1/returns/invalid/custody');
  assert.equal(
    rewriteCustodyPath('http://h/API/v1/returns/%E0%A4/custody/handovers?x=1'),
    'http://h/API/v1/returns/invalid/custody/handovers?x=1'
  );
  assert.equal(rewriteCustodyPath(`/api/v1/returns/${R}/custody`), `/api/v1/returns/${R}/custody`);
  assert.equal(rewriteCustodyPath('/api/v1/returns/%FF/other'), '/api/v1/returns/%FF/other');
  assert.equal(declaresBody({ 'content-length': '00' }), false);
  assert.equal(declaresBody({ 'content-length': '0x1' }), true);
  assert.equal(declaresBody({ 'transfer-encoding': 'chunked' }), true);
  assert.equal(declaresBody({}), false);
});

type Fake = EventEmitter & Record<string, any>;
function run(method: string, url: string, headers: Record<string, string>, chunks: string[]) {
  let mw: any;
  registerReturnCustodyHttp({ use: (fn: unknown) => (mw = fn) });
  const req: Fake = Object.assign(new EventEmitter(), { method, url, headers, resume() {} });
  const res: Fake = Object.assign(new EventEmitter(), {
    status: 0,
    body: '',
    writeHead(s: number) {
      res.status = s;
    },
    end(b: string) {
      res.body = b;
    },
  });
  let passed = false;
  mw(req, res, () => (passed = true));
  for (const c of chunks) req.emit('data', Buffer.from(c));
  req.emit('end');
  return { req, res, passed };
}

test('AC-RET-05-04/09 D6 body problems are recorded for after authorization, never answered early', () => {
  const json = { 'content-type': 'application/json', 'content-length': '40' };
  const deferred = (r: ReturnType<typeof run>, problem: string) => {
    // The permission guard and the service decide first; nothing is written here.
    assert.equal(r.passed, true);
    assert.equal(r.res.status, 0);
    assert.equal(r.req.custodyBodyProblem, problem);
    assert.equal(r.req._body, true);
    assert.equal(r.req.body, undefined);
  };
  deferred(run('GET', `/api/v1/returns/${R}/custody`, json, ['{}']), 'NOT_ALLOWED');
  const ok = run('POST', `/api/v1/returns/${R}/custody/handovers`, json, [`{"to_user_id":"${U}"}`]);
  assert.equal(ok.passed, true);
  assert.equal(ok.req.custodyBodyProblem, undefined);
  assert.equal(ok.req._body, true);
  assert.deepEqual(ok.req.body, { to_user_id: U });
  const post = (headers: Record<string, string>, chunks: string[]) =>
    run('POST', `/api/v1/returns/${R}/custody/handovers`, headers, chunks);
  deferred(post(json, [`{"to_user_id":"${U}","to_user_id":"${M}"}`]), 'DUPLICATE_KEY');
  const bad = post(json, ['{"secret-value']);
  deferred(bad, 'INVALID_JSON');
  deferred(post({ 'content-type': 'text/plain', 'content-length': '2' }, ['{}']), 'NOT_JSON');
  deferred(post(json, ['x'.repeat(1025)]), 'TOO_LONG');
  deferred(post({ ...json, 'content-length': '1025' }, []), 'TOO_LONG');
  const none = post({ 'content-length': '0' }, []);
  assert.equal(none.passed, true);
  assert.equal(none.req.custodyBodyProblem, undefined);
});

test('AC-RET-05-09 a recorded body problem becomes the canonical 400/413 without echo', () => {
  rejectsField(() => bodyRejected('INVALID_JSON'), 400, 'body');
  rejectsField(() => bodyRejected('NOT_ALLOWED'), 400, 'body');
  rejectsField(() => bodyRejected('TOO_LONG'), 413, 'body');
  assert.throws(
    () => bodyRejected('DUPLICATE_KEY'),
    (e: any) => e.getResponse().error.fields[0].code === 'DUPLICATE_KEY'
  );
});

function filtered(exception: unknown) {
  const sent: any = { headers: {} };
  const res = {
    setHeader(k: string, v: string) {
      sent.headers[k] = v;
      return res;
    },
    status(s: number) {
      sent.status = s;
      return res;
    },
    end(b: string) {
      sent.body = JSON.parse(b);
    },
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ correlationId: 'corr-1' }),
      getResponse: () => res,
    }),
  } as unknown as ArgumentsHost;
  new ReturnCustodyFilter().catch(exception, host);
  return sent;
}

test('AC-RET-05-10 D8 the filter keeps canonical errors and never leaks others', () => {
  const conflict = filtered(new CanonicalApiException(409, 'IDEMPOTENCY_CONFLICT', 'x'));
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.error.code, 'IDEMPOTENCY_CONFLICT');
  assert.equal(conflict.body.meta.correlation_id, 'corr-1');
  assert.equal(conflict.headers['Cache-Control'], 'private, no-store');
  const original = console.error;
  console.error = () => {};
  try {
    const crash = filtered(new Error('secret-value'));
    assert.equal(crash.status, 500);
    assert.ok(!JSON.stringify(crash.body).includes('secret-value'));
  } finally {
    console.error = original;
  }
});

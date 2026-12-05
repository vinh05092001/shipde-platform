import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import {
  raiseRecordBodyError,
  registerClaimDeadlineRecordHttp,
  rewriteRecordPath,
} from './claim-deadline-record-http';

const ID = '33333333-3333-4333-8333-333333333333';

type FakeRequest = {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: unknown;
  _body?: boolean;
  claimDeadlineBodyRefused?: boolean;
  resumed?: boolean;
  resume: () => void;
};

function run(method: string, url: string, headers: Record<string, string> = {}) {
  let reader: ((req: FakeRequest, res: unknown, next: () => void) => void) | undefined;
  registerClaimDeadlineRecordHttp({ use: (fn: typeof reader) => (reader = fn) });
  const req: FakeRequest = {
    method,
    url,
    headers: { ...headers },
    resume() {
      this.resumed = true;
    },
  };
  let nexts = 0;
  reader?.(req, {}, () => nexts++);
  assert.equal(nexts, 1, 'the reader always passes the request on');
  return req;
}

test('AC-CLM-01-10 an undecodable claim id becomes a fixed unknown id', () => {
  assert.equal(rewriteRecordPath('/api/v1/claims/%FF/deadline'), '/api/v1/claims/invalid/deadline');
  assert.equal(
    rewriteRecordPath('http://h/API/v1/claims/%E0%A4%A/deadline/?x=1'),
    'http://h/API/v1/claims/invalid/deadline/?x=1'
  );
  assert.equal(rewriteRecordPath(`/api/v1/claims/${ID}/deadline`), `/api/v1/claims/${ID}/deadline`);
  assert.equal(rewriteRecordPath('/api/v1/claims/%FF/submit'), '/api/v1/claims/%FF/submit');
  assert.equal(run('POST', '/api/v1/claims/%FF/deadline').url, '/api/v1/claims/invalid/deadline');
});

test('AC-CLM-01-10 a body is drained unread, recorded and no later parser sees it', () => {
  const sent = run('POST', `/api/v1/claims/${ID}/deadline`, {
    'content-length': '12',
    'content-type': 'application/json',
  });
  assert.equal(sent.claimDeadlineBodyRefused, true);
  assert.equal(sent.resumed, true);
  assert.equal(sent._body, true);
  assert.equal(sent.body, undefined);
  assert.equal(sent.headers['content-length'], undefined);
  const chunked = run('POST', `/api/v1/claims/${ID}/deadline/`, { 'transfer-encoding': 'chunked' });
  assert.equal(chunked.claimDeadlineBodyRefused, true);
  assert.equal(chunked.headers['transfer-encoding'], undefined);
  // A decimal-zero length is no body; other routes and methods are untouched.
  const empty = run('POST', `/api/v1/claims/${ID}/deadline`, { 'content-length': '00' });
  assert.equal(empty.claimDeadlineBodyRefused, undefined);
  assert.equal(empty.headers['content-length'], undefined);
  const submit = run('POST', `/api/v1/claims/${ID}/submit`, { 'content-length': '16' });
  assert.equal(submit.claimDeadlineBodyRefused, undefined);
  assert.equal(submit.headers['content-length'], '16');
  const read = run('GET', '/api/v1/claims/deadline', { 'content-length': '3' });
  assert.equal(read.claimDeadlineBodyRefused, undefined);
});

test('AC-CLM-01-10 the refusal is the canonical 400 naming only the body', () => {
  raiseRecordBodyError({});
  assert.throws(
    () => raiseRecordBodyError({ claimDeadlineBodyRefused: true }),
    (err: unknown) => {
      assert.ok(err instanceof CanonicalApiException);
      assert.equal(err.getStatus(), 400);
      assert.equal(err.code, 'VALIDATION_ERROR');
      assert.deepEqual(
        err.fields?.map((f) => `${f.field}:${f.code}`),
        ['body:NOT_ALLOWED']
      );
      return true;
    }
  );
});

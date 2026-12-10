import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  fetchIssueCases,
  IssueError,
  openIssueCase,
} from '@/features/return-issues/issue-cases-api';
import { afterOpen, settleAnswer } from '@/features/return-issues/useReturnIssues';
import { caseBody, errorBody, listBody, RETURN_ID, SERVER_TEXT } from './return-issue-fixtures';

// FEAT-RET-06 Slice B, AC-RET-06-15/16/17: requests, failure kinds, the open command and session.
type Sent = { url: string; init: RequestInit };
const sent: Sent[] = [];
const realFetch = globalThis.fetch;
const signal = () => new AbortController().signal;

function answer(status: number, body: unknown, headers: Record<string, string> = {}) {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return new Response(body === undefined ? 'not json' : JSON.stringify(body), {
      status,
      headers,
    });
  }) as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  sent.length = 0;
});

async function failure(run: () => Promise<unknown>): Promise<IssueError> {
  try {
    await run();
  } catch (error) {
    assert.ok(error instanceof IssueError);
    return error;
  }
  throw new Error('expected a failure');
}

test('the list is a GET of the return with the session token', async () => {
  answer(200, listBody());
  const read = await fetchIssueCases('tok-1', RETURN_ID, signal());
  assert.equal(read.cases.length, 1);
  assert.match(sent[0].url, new RegExp(`/api/v1/returns/${RETURN_ID}/issue-cases$`));
  assert.equal((sent[0].init.headers as Record<string, string>).Authorization, 'Bearer tok-1');
  assert.equal(sent[0].init.method, undefined);
});

test('each status maps to one kind; server text never reaches the error', async () => {
  const cases: [number, unknown, string, string | null][] = [
    [401, errorBody('SESSION_INVALID'), 'session', null],
    [403, errorBody('SCOPE_FORBIDDEN'), 'forbidden', null],
    [404, errorBody('RETURN_NOT_FOUND'), 'not_found', null],
    [400, errorBody('VALIDATION_ERROR'), 'rejected', null],
    [413, errorBody('PAYLOAD_TOO_LARGE'), 'rejected', null],
    [409, errorBody('RETURN_NOT_RECEIVED'), 'conflict', 'RETURN_NOT_RECEIVED'],
    [409, errorBody('WAYBILL_MISSING'), 'conflict', 'WAYBILL_MISSING'],
    [409, errorBody('EVIDENCE_REQUIRED'), 'conflict', 'EVIDENCE_REQUIRED'],
    [409, errorBody('ISSUE_CASE_CONFLICT'), 'conflict', 'ISSUE_CASE_CONFLICT'],
    [409, errorBody('SOMETHING_NEW'), 'conflict', null],
    [503, errorBody('SERVICE_UNAVAILABLE'), 'unavailable', null],
    [200, { success: true }, 'unavailable', null],
    [201, undefined, 'unavailable', null],
  ];
  for (const [status, body, kind, code] of cases) {
    answer(status, body, { 'x-correlation-id': 'corr-head' });
    const error = await failure(() => openIssueCase('tok-1', RETURN_ID, 'DAMAGED', signal()));
    assert.equal(error.kind, kind, `status ${status}`);
    assert.equal(error.code, code);
    assert.ok(!JSON.stringify(error).includes(SERVER_TEXT) && !error.message.includes(SERVER_TEXT));
    assert.ok(error.correlationId?.startsWith('corr-'));
  }
  globalThis.fetch = (async () => {
    throw new TypeError('network down');
  }) as unknown as typeof fetch;
  assert.equal(
    (await failure(() => fetchIssueCases('tok-1', RETURN_ID, signal()))).kind,
    'unavailable'
  );
});

test('open sends exactly the issue type; 201 opened, 200 already open', async () => {
  answer(201, caseBody());
  const opened = await openIssueCase('tok-1', RETURN_ID, 'DAMAGED', signal());
  assert.equal(opened.created, true);
  assert.equal(sent[0].init.method, 'POST');
  assert.equal(sent[0].init.body, '{"issue_type":"DAMAGED"}');
  answer(200, caseBody({ evidence_attachment_ids: [] }));
  assert.equal((await openIssueCase('tok-1', RETURN_ID, 'DAMAGED', signal())).created, false);
});

function storeToken(token: string | null) {
  Object.assign(globalThis, {
    window: globalThis,
    localStorage: { getItem: (key: string) => (key === 'shipde_session_ref' ? token : null) },
  });
}

test('an unknown outcome keeps the command; a proven one settles it', () => {
  const command = { returnId: RETURN_ID, issueType: 'DAMAGED' as const };
  const lost = afterOpen(command, { value: null, error: new IssueError('unavailable') }, false);
  assert.equal(lost.command, command);
  assert.equal(lost.uncertain, true);
  const refused = afterOpen(
    command,
    { value: null, error: new IssueError('conflict', 'c', 'EVIDENCE_REQUIRED') },
    true
  );
  assert.equal(refused.command, null);
  assert.equal(refused.uncertain, false);
  const signedOut = afterOpen(command, { value: null, error: new IssueError('session') }, true);
  assert.equal(signedOut.command, command);
  const done = afterOpen(
    command,
    { value: { created: true, caseId: 'x', correlationId: 'c' }, error: null },
    true
  );
  assert.equal(done.command, null);
  assert.equal(done.done?.issueType, 'DAMAGED');
});

test('an answer after the stored session changed is dropped', () => {
  storeToken('tok-2');
  const late = settleAnswer({ value: 'cases' }, 'tok-1');
  assert.equal(late.value, null);
  assert.equal(late.error?.kind, 'session_changed');
  storeToken('tok-1');
  assert.equal(settleAnswer({ value: 'cases' }, 'tok-1').value, 'cases');
  assert.equal(
    settleAnswer({ caught: new Error(SERVER_TEXT) }, 'tok-1').error?.kind,
    'unavailable'
  );
  const command = { returnId: RETURN_ID, issueType: 'WRONG_ITEM' as const };
  const changed = afterOpen(command, settleAnswer({ caught: null }, 'tok-9'), false);
  assert.equal(changed.command, command);
  assert.equal(changed.uncertain, true);
});

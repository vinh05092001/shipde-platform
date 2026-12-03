import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { decodeErrorBody, saveDraft } from '@/features/support/draft-api';
import {
  attachDraft,
  chooseDraft,
  discardSubmittedDraft,
  editDraft,
  flushDraft,
  getDraftSnapshot,
  leaveDraft,
  resetDraftStore,
} from '@/features/support/draft-store';

// FEAT-COM-08 B, review round 1: the four repros against the store with a held transport.
const storage = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  },
});

const owner = (token: string) => ({ token, merchantId: 'm', userId: 'u' });
function signIn(token: string) {
  storage.set('shipde_token', token);
  storage.set('shipde_merchant', JSON.stringify({ id: 'm' }));
  return owner(token);
}

type Sent = { method: string; body: { version: number | null; fields: unknown } | null };
function transport() {
  const sent: Sent[] = [];
  const answers: Array<(res: Response) => void> = [];
  globalThis.fetch = ((_url: unknown, init: RequestInit) => {
    sent.push({
      method: init.method ?? 'GET',
      body: typeof init.body === 'string' ? JSON.parse(init.body) : null,
    });
    return new Promise<Response>((resolve) => answers.push(resolve));
  }) as typeof fetch;
  return { sent, answer: (res: Response) => answers.shift()!(res) };
}

const meta = { correlation_id: 'corr-1' };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const draft = (version: number, subject: string) =>
  json(200, {
    data: {
      form_key: 'support_request',
      version,
      fields: { subject, description: '' },
      saved_at: '2026-12-02T03:04:05.000Z',
      expires_at: '2026-12-09T03:04:05.000Z',
    },
    meta,
  });
const error = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  json(status, { error: { code, message: 'x', retryable: false, ...extra }, meta });
const none = () => error(404, 'RESOURCE_NOT_FOUND');
const text = (subject: string) => ({ subject, description: '' });
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(() => {
  storage.clear();
  resetDraftStore();
});

test('repro 1: leaving while a PUT is in flight sends the newer text after it', async () => {
  const { sent, answer } = transport();
  attachDraft(signIn('t1'), () => {});
  await settle();
  answer(none());
  await settle();
  editDraft(text('A'));
  flushDraft(false);
  await settle();
  editDraft(text('AB'));
  flushDraft(false); // the form unmounts while PUT A is in flight
  leaveDraft();
  answer(draft(1, 'A'));
  await settle();
  assert.deepEqual(sent.at(-1), { method: 'PUT', body: { version: 1, fields: text('AB') } });
  assert.equal(getDraftSnapshot().values.subject, 'AB', 'unsent text is never erased');
  answer(draft(2, 'AB'));
  await settle();
  assert.equal(getDraftSnapshot().values.subject, '', 'forgotten once the server has it');
});

test('repro 2: an open conflict survives re-sign-in and never auto-saves over the newer draft', async () => {
  const { sent, answer } = transport();
  attachDraft(signIn('t1'), () => {});
  await settle();
  answer(draft(1, 'base'));
  await settle();
  chooseDraft('restore');
  editDraft(text('mine'));
  flushDraft(false);
  await settle();
  answer(error(409, 'CONFLICT', { current_version: 2 }));
  await settle();
  answer(draft(2, 'theirs'));
  await settle();
  assert.equal(getDraftSnapshot().offer?.kind, 'conflict');
  assert.equal(getDraftSnapshot().version, 1, 'the base moves only when the user picks');
  attachDraft(null, () => {});
  attachDraft(signIn('t2'), () => {});
  await settle();
  answer(draft(2, 'theirs'));
  await settle();
  assert.equal(getDraftSnapshot().offer?.kind, 'conflict');
  assert.equal(getDraftSnapshot().values.subject, 'mine');
  assert.equal(sent.filter((entry) => entry.method === 'PUT').length, 1);
});

test('repro 3a: a failed keyboard discard keeps the offer and reports it', async () => {
  const { sent, answer } = transport();
  attachDraft(signIn('t1'), () => {});
  await settle();
  answer(draft(2, 'old'));
  await settle();
  chooseDraft('discard');
  await settle();
  assert.equal(sent.at(-1)?.method, 'DELETE');
  answer(error(500, 'INTERNAL_ERROR'));
  await settle();
  const after = getDraftSnapshot();
  assert.equal(after.offer?.kind, 'recover');
  assert.equal(after.discard, 'failed');
});

test('repro 3b: a failed post-create discard is retried before the draft is offered again', async () => {
  const { sent, answer } = transport();
  const first = signIn('t1');
  attachDraft(first, () => {});
  await settle();
  answer(none());
  await settle();
  discardSubmittedDraft(first);
  await settle();
  assert.equal(sent.at(-1)?.method, 'DELETE');
  answer(error(500, 'INTERNAL_ERROR'));
  await settle();
  attachDraft(first, () => {});
  await settle();
  assert.equal(sent.at(-1)?.method, 'DELETE', 'the discard is retried first');
  answer(new Response(null, { status: 204 }));
  await settle();
  assert.equal(sent.at(-1)?.method, 'GET');
  answer(none());
  await settle();
  assert.equal(getDraftSnapshot().offer, null);
});

test('repro 4: a 409 without code/message/retryable/correlation_id never triggers a write', async () => {
  const { sent, answer } = transport();
  attachDraft(signIn('t1'), () => {});
  await settle();
  answer(none());
  await settle();
  editDraft(text('A'));
  flushDraft(false);
  await settle();
  answer(json(409, { error: { current_version: null }, meta: {} }));
  await settle();
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(sent.filter((entry) => entry.method === 'PUT').length, 1);
  assert.equal(getDraftSnapshot().phase, 'failed');
});

test('error bodies decode strictly against ErrorResponse', async () => {
  const ok = { error: { code: 'C', message: 'm', retryable: false }, meta };
  assert.ok(decodeErrorBody(ok));
  for (const bad of [
    null,
    { error: { message: 'm', retryable: false }, meta },
    { error: { code: 'C', retryable: false }, meta },
    { error: { code: 'C', message: 'm' }, meta },
    { error: { code: 'C', message: 'm', retryable: 'no' }, meta },
    { error: { code: 'C', message: 'm', retryable: false }, meta: {} },
    { error: { code: 'C', message: 'm', retryable: false, next_action: 1 }, meta },
    { error: { code: 'C', message: 'm', retryable: false, fields: {} }, meta },
    { error: { code: 'C', message: 'm', retryable: false, fields: [{ field: 1 }] }, meta },
  ]) {
    assert.equal(decodeErrorBody(bad), null, JSON.stringify(bad));
  }
  const { answer } = transport();
  const conflict = async (body: unknown) => {
    const pending = saveDraft('t', 1, text('A'), new AbortController().signal);
    answer(json(409, body));
    return pending;
  };
  const valid = { ...ok, error: { ...ok.error, code: 'CONFLICT', current_version: 3 } };
  assert.deepEqual(await conflict(valid), { kind: 'conflict', currentVersion: 3 });
  for (const bad of [
    { ...valid, error: { ...valid.error, code: 'OTHER' } },
    { ...valid, error: { ...valid.error, current_version: 0 } },
    { ...valid, error: { ...ok.error, code: 'CONFLICT' } },
  ]) {
    assert.deepEqual(await conflict(bad), { kind: 'failed' });
  }
});

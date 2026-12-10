import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  attachDraft,
  chooseDraft,
  editDraft,
  enterDraft,
  flushDraft,
  getDraftSnapshot,
  leaveDraft,
  pauseDraft,
  resetDraftStore,
} from '@/features/support/draft-store';
import { createSupportCommand } from '@/features/support/support-command';
import { sendCreate } from '@/features/support/useSupportCreate';

// FEAT-COM-08 B, review round 9 (D8): the server says which create wrote a tombstone
// (`discarded_by_create`). Only the form whose own create id it names ends its text; every other
// tombstone continues the draft. A create's answer is applied only while its session is stored.
const local = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => void local.set(k, v),
    removeItem: (k: string) => void local.delete(k),
  },
});
const signIn = (token: string, merchantId = 'm') => {
  local.set('shipde_session_ref', token);
  local.set('shipde_merchant', JSON.stringify({ id: merchantId }));
  return { token, merchantId, userId: 'u' };
};

/** Every request waits until the test answers it, in any order (by its index). */
function transport() {
  const sent: Array<{ method: string; body: Record<string, unknown> | null }> = [];
  const pending: Array<(r: Response | Error) => void> = [];
  globalThis.fetch = ((_url: string, init: RequestInit) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    sent.push({ method: init.method ?? 'GET', body });
    return new Promise<Response>((resolve, reject) =>
      pending.push((r) => (r instanceof Error ? reject(r) : resolve(r)))
    );
  }) as typeof fetch;
  return {
    sent,
    methods: () => sent.map((r) => r.method),
    answer: (index: number, res: Response | Error) => pending[index](res),
  };
}

const meta = { correlation_id: 'corr-1' };
const json = (status: number, body: object) => new Response(JSON.stringify(body), { status });
const error = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  json(status, { error: { code, message: 'x', retryable: false, ...extra }, meta });
const tombstone = (version: number, by: string | null) =>
  error(409, 'DRAFT_DISCARDED', {
    current_version: null,
    discarded_version: version,
    discarded_by_create: by,
  });
const draft = (version: number, subject: string, description: string) =>
  json(200, {
    data: {
      form_key: 'support_request',
      version,
      fields: { subject, description },
      saved_at: '2026-12-02T03:04:05.000Z',
      expires_at: '2026-12-09T03:04:05.000Z',
    },
    meta,
  });
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 2));
};
const WRITER = '0b9c2f4e-7a1d-4c3e-9f5a-2d6b8e1c4a7f';
const OTHER_CREATE = '5e3a1c7d-2b4f-4e6a-8c9d-1f2e3a4b5c6d';
const SUBJECT = 'Không in được nhãn GHN';
const DESCRIPTION = 'Máy in báo lỗi khi in nhãn vận đơn.';
const command = (subject: string, version: number | null) =>
  createSupportCommand(subject, DESCRIPTION, { version, writer: WRITER })!;
const reopen = () => {
  leaveDraft();
  enterDraft();
  pauseDraft(false);
  flushDraft(false);
};

beforeEach(() => {
  local.clear();
  resetDraftStore();
});

test('P0: a DELETE tombstone never erases text whose create did not commit', async () => {
  const net = transport();
  const owner = signIn('t1');
  attachDraft(owner, () => {});
  await settle();
  net.answer(0, draft(1, 'Bản cũ', 'Nội dung cũ của bản nháp.'));
  await settle();
  chooseDraft('restore');
  // Edited and submitted before the autosave fired; the POST never reaches the API.
  const edited = { subject: SUBJECT, description: DESCRIPTION };
  editDraft(edited);
  pauseDraft(true);
  const create = sendCreate(owner, command(SUBJECT, 1), new AbortController().signal, () => {});
  await settle();
  net.answer(1, new TypeError('connection lost'));
  await assert.rejects(create);
  // Tab B discarded version 1 (a tombstone that names no create). Reopening tab A saves X.
  reopen();
  await settle();
  assert.deepEqual(net.methods(), ['GET', 'POST', 'PUT']);
  net.answer(2, tombstone(2, null));
  await settle();
  const s = getDraftSnapshot();
  assert.deepEqual(s.values, edited, 'the unsent text is kept');
  assert.equal(s.dirty, true);
  assert.deepEqual(net.methods(), ['GET', 'POST', 'PUT', 'PUT'], 'continued at once');
  assert.deepEqual(net.sent[3].body?.version, 2, 'from the tombstone version');
});

test('P0: a tombstone written by another create (another id) also keeps the text', async () => {
  const net = transport();
  const owner = signIn('t1');
  attachDraft(owner, () => {});
  await settle();
  net.answer(0, error(404, 'RESOURCE_NOT_FOUND'));
  await settle();
  editDraft({ subject: SUBJECT, description: DESCRIPTION });
  pauseDraft(true);
  const create = sendCreate(owner, command(SUBJECT, null), new AbortController().signal, () => {});
  await settle();
  net.answer(1, new TypeError('connection lost'));
  await assert.rejects(create);
  reopen();
  await settle();
  net.answer(2, tombstone(1, OTHER_CREATE));
  await settle();
  assert.equal(getDraftSnapshot().values.subject, SUBJECT);
  assert.deepEqual(net.methods(), ['GET', 'POST', 'PUT', 'PUT']);
});

test('P1: an earlier PUT that gets the own create tombstone never resurrects the ticket text', async () => {
  const net = transport();
  const owner = signIn('t1');
  attachDraft(owner, () => {});
  await settle();
  net.answer(0, error(404, 'RESOURCE_NOT_FOUND'));
  await settle();
  editDraft({ subject: 'Bản A ban đầu', description: '' });
  flushDraft(false); // PUT A, still in flight
  await settle();
  const submitted = { subject: SUBJECT, description: DESCRIPTION };
  editDraft(submitted);
  pauseDraft(true);
  const sent = command(SUBJECT, null);
  const create = sendCreate(owner, sent, new AbortController().signal, () => {});
  await settle();
  assert.deepEqual(net.methods(), ['GET', 'PUT', 'POST']);
  net.answer(2, new TypeError('connection lost')); // committed; its answer lost
  await assert.rejects(create);
  // PUT A lands after the create: the tombstone names this form's create.
  net.answer(1, tombstone(1, sent.draft!.createId));
  await settle();
  let s = getDraftSnapshot();
  assert.deepEqual([s.values.subject, s.dirty, s.creating], ['', false, null], 'ended');
  pauseDraft(false); // the form unlocks (or is reopened) and flushes
  flushDraft(false);
  await settle();
  assert.deepEqual(net.methods(), ['GET', 'PUT', 'POST'], 'B is never saved again');
  // New text afterwards is new work and starts from the tombstone's version.
  editDraft({ subject: 'Câu hỏi khác', description: '' });
  flushDraft(false);
  await settle();
  assert.deepEqual(net.sent[3].body?.version, 1);
  s = getDraftSnapshot();
  assert.equal(s.values.subject, 'Câu hỏi khác');
});

test('P1: text typed after the own create is kept when its tombstone arrives', async () => {
  const net = transport();
  const owner = signIn('t1');
  attachDraft(owner, () => {});
  await settle();
  net.answer(0, error(404, 'RESOURCE_NOT_FOUND'));
  await settle();
  editDraft({ subject: SUBJECT, description: DESCRIPTION });
  pauseDraft(true);
  const sent = command(SUBJECT, null);
  const create = sendCreate(owner, sent, new AbortController().signal, () => {});
  await settle();
  net.answer(1, new TypeError('connection lost'));
  await assert.rejects(create);
  reopen();
  editDraft({ subject: 'Một yêu cầu mới', description: '' }); // the form was reopened and edited
  flushDraft(false);
  await settle();
  net.answer(2, tombstone(1, sent.draft!.createId));
  await settle();
  assert.equal(getDraftSnapshot().values.subject, 'Một yêu cầu mới');
  assert.deepEqual(net.sent.at(-1)?.body?.version, 1, 'new work continues from the tombstone');
});

test('P1-3: a create answer for a session no longer stored is not applied', async () => {
  const net = transport();
  const alice = signIn('alice');
  const ok = sendCreate(alice, command(SUBJECT, null), new AbortController().signal, () => {});
  await settle();
  signIn('bob', 'm2'); // tab B signs in while the POST is in flight
  net.answer(0, json(201, { data: { id: '9d4c7a2e-3f1b-4a6c-8e5d-7b2a1c9f0e3d' }, meta }));
  assert.equal(await ok, null, 'no ticket set, no draft cleared, no navigation');
  signIn('alice');
  const rejected = sendCreate(
    alice,
    command(SUBJECT, null),
    new AbortController().signal,
    () => {}
  );
  await settle();
  signIn('bob', 'm2');
  net.answer(1, error(400, 'VALIDATION_ERROR'));
  assert.equal(await rejected, null, 'an error answer is not applied either');
  // The same session still gets its answer.
  const mine = signIn('carol');
  const created = sendCreate(mine, command(SUBJECT, null), new AbortController().signal, () => {});
  await settle();
  net.answer(2, json(201, { data: { id: '9d4c7a2e-3f1b-4a6c-8e5d-7b2a1c9f0e3d' }, meta }));
  assert.equal((await created)?.id, '9d4c7a2e-3f1b-4a6c-8e5d-7b2a1c9f0e3d');
});

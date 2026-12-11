import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  attachDraft,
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

// FEAT-COM-08 B, review round 8 (D8): the create obeys the stored-session rule of every draft
// request, and a tombstone for text sent in a possibly committed create ends that text.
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

function transport() {
  const sent: string[] = [];
  const pending: Array<(r: Response | Error) => void> = [];
  globalThis.fetch = ((url: string, init: RequestInit) => {
    sent.push(`${init.method ?? 'GET'}${url.split(/support_request|support\/requests/)[1]}`);
    return new Promise<Response>((resolve, reject) =>
      pending.push((r) => (r instanceof Error ? reject(r) : resolve(r)))
    );
  }) as typeof fetch;
  return { sent, answer: (res: Response | Error) => pending.shift()!(res) };
}

const meta = { correlation_id: 'corr-1' };
const json = (status: number, body: object) => new Response(JSON.stringify(body), { status });
const error = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  json(status, { error: { code, message: 'x', retryable: false, ...extra }, meta });
const tombstone = (version: number, by: string | null = null) =>
  error(409, 'DRAFT_DISCARDED', {
    current_version: null,
    discarded_version: version,
    discarded_by_create: by,
  });
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 2));
};
const SUBJECT = 'Không in được nhãn GHN';
const DESCRIPTION = 'Máy in báo lỗi khi in nhãn vận đơn.';
const WRITER = '0b9c2f4e-7a1d-4c3e-9f5a-2d6b8e1c4a7f';
const command = () =>
  createSupportCommand(SUBJECT, DESCRIPTION, { version: null, writer: WRITER })!;

beforeEach(() => {
  local.clear();
  resetDraftStore();
});

test('P1-1: a create from a tab whose session is no longer stored sends nothing', async () => {
  const net = transport();
  const alice = signIn('alice');
  signIn('bob', 'm2'); // tab B signs in; tab A still holds Alice's form
  let signedOut = 0;
  const result = await sendCreate(alice, command(), new AbortController().signal, () => {
    signedOut += 1;
  });
  assert.equal(result, null);
  assert.deepEqual(net.sent, [], 'no POST with the captured token');
  assert.equal(signedOut, 0);
});

test('P1-1: a create 401 signs out only while its token is still the stored one', async () => {
  const net = transport();
  const alice = signIn('alice');
  let signedOut = 0;
  const out = () => void (signedOut += 1);
  const stale = sendCreate(alice, command(), new AbortController().signal, out);
  await settle();
  signIn('bob'); // another tab replaced the stored session while the POST was in flight
  net.answer(error(401, 'UNAUTHENTICATED'));
  // Round 9: an answer for a session no longer stored is not applied (nothing shown).
  assert.equal(await stale, null);
  assert.equal(signedOut, 0, "Bob's session is not cleared by Alice's 401");
  const fresh = sendCreate(signIn('carol'), command(), new AbortController().signal, out);
  await settle();
  net.answer(error(401, 'UNAUTHENTICATED'));
  await assert.rejects(fresh);
  assert.equal(signedOut, 1);
});

test('P1-2: after a lost create answer, reopening the form never saves the submitted text again', async () => {
  const net = transport();
  const owner = signIn('t1');
  attachDraft(owner, () => {});
  await settle();
  net.answer(error(404, 'RESOURCE_NOT_FOUND'));
  await settle();
  // Valid text submitted before the autosave debounce fired: no draft was ever saved.
  editDraft({ subject: SUBJECT, description: DESCRIPTION });
  pauseDraft(true);
  const sent = command();
  const create = sendCreate(owner, sent, new AbortController().signal, () => {});
  await settle();
  net.answer(new TypeError('connection lost')); // committed with its tombstone; answer lost
  await assert.rejects(create);
  // Leave and reopen: the remounted form is not paused; its autosave meets the tombstone.
  leaveDraft();
  enterDraft();
  pauseDraft(false);
  flushDraft(false);
  await settle();
  net.answer(tombstone(2, sent.draft!.createId)); // round 9: the tombstone names this create
  await settle();
  assert.deepEqual(net.sent, ['GET', 'POST', 'PUT']);
  const s = getDraftSnapshot();
  assert.equal(s.values.subject, '', 'the submitted text is ended, not kept');
  assert.equal(s.dirty, false);
  flushDraft(false);
  await settle();
  assert.deepEqual(net.sent, ['GET', 'POST', 'PUT'], 'no resave');
  // New text afterwards is new work: it starts a draft from the tombstone's version.
  editDraft({ subject: 'Câu hỏi khác', description: '' });
  flushDraft(false);
  await settle();
  assert.equal(net.sent.length, 4);
});

test('P1-2: a tombstone for text never sent in a create still continues the draft', async () => {
  const net = transport();
  attachDraft(signIn('t1'), () => {});
  await settle();
  net.answer(error(404, 'RESOURCE_NOT_FOUND'));
  await settle();
  editDraft({ subject: 'Bản nháp', description: '' });
  flushDraft(false);
  await settle();
  net.answer(tombstone(5)); // another tab discarded the draft: the typed text is kept and resent
  await settle();
  assert.deepEqual(net.sent, ['GET', 'PUT', 'PUT']);
  assert.equal(getDraftSnapshot().values.subject, 'Bản nháp');
});

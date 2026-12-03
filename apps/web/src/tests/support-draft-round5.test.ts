import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  attachDraft,
  discardSubmittedDraft,
  editDraft,
  flushDraft,
  getDraftSnapshot,
  ownedDraft,
  resetDraftStore,
} from '@/features/support/draft-store';

// FEAT-COM-08 B, review round 5 (D8): the owner is checked during render, a confirmed post-create
// DELETE is never repeated, and its answer counts only while its session is still stored.
const local = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => void local.set(k, v),
    removeItem: (k: string) => void local.delete(k),
  },
});
const signIn = (token: string, userId = 'u') => {
  local.set('shipde_token', token);
  local.set('shipde_merchant', JSON.stringify({ id: 'm' }));
  return { token, merchantId: 'm', userId };
};

function transport() {
  const sent: string[] = [];
  const pending: Array<(r: Response) => void> = [];
  globalThis.fetch = ((_url: unknown, init: RequestInit) => {
    sent.push(init.method ?? 'GET');
    return new Promise<Response>((resolve) => pending.push(resolve));
  }) as typeof fetch;
  return { sent, answer: (res: Response) => pending.shift()!(res) };
}

const meta = { correlation_id: 'corr-1' };
const none = () =>
  new Response(
    JSON.stringify({ error: { code: 'RESOURCE_NOT_FOUND', message: 'x', retryable: false }, meta }),
    { status: 404 }
  );
const gone = () => new Response(null, { status: 204 });
const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 2));
};
const TICKET = 'Không in được nhãn GHN';
const text = (subject: string) => ({ subject, description: '' });

/** Signs in, reads nothing, types the ticket's text, saves it (200), then creates the ticket. */
async function submitted(net: ReturnType<typeof transport>, owner: ReturnType<typeof signIn>) {
  attachDraft(owner, () => {});
  await settle();
  net.answer(none());
  await settle();
  editDraft(text(TICKET));
  flushDraft(false);
  await settle();
  net.answer(
    new Response(
      JSON.stringify({
        data: {
          form_key: 'support_request',
          version: 1,
          fields: text(TICKET),
          saved_at: '2026-12-02T03:04:05.000Z',
          expires_at: '2026-12-09T03:04:05.000Z',
        },
        meta,
      }),
      { status: 200 }
    )
  );
  await settle();
  discardSubmittedDraft(owner);
  await settle();
}

beforeEach(() => {
  local.clear();
  resetDraftStore();
});

test("P0: another user never renders the previous user's text, even before the store switches", async () => {
  const net = transport();
  attachDraft(signIn('t1', 'alice'), () => {});
  await settle();
  net.answer(none());
  await settle();
  editDraft(text(TICKET));
  // Alice's session ends; Bob signs in and the form renders before attachDraft runs (an effect).
  signIn('t2', 'bob');
  assert.equal(getDraftSnapshot().identity, 'm:alice', 'the store still holds her text');
  const first = ownedDraft('m', 'bob');
  assert.equal(first.values.subject, '', "Bob's first render shows no text");
  assert.equal(first.offer, null);
  assert.equal(ownedDraft('m', 'alice').values.subject, TICKET, 'she keeps it');
  assert.equal(ownedDraft(null, null).values.subject, TICKET, 'signed out: kept and locked');
});

test('P0: a reopened form does not repeat a post-create DELETE the earlier one confirmed', async () => {
  const net = transport();
  const owner = signIn('t1');
  await submitted(net, owner);
  assert.deepEqual(net.sent, ['GET', 'PUT', 'DELETE']);
  // The form is reopened while the 204 is delayed; another tab then saves a new draft.
  attachDraft(owner, () => {});
  await settle();
  net.answer(gone());
  await settle();
  assert.deepEqual(net.sent, ['GET', 'PUT', 'DELETE', 'GET'], 'read, no second DELETE');
  net.answer(none());
  await settle();
  assert.equal(getDraftSnapshot().pendingDiscard, null);
});

test('P0: an unconfirmed post-create DELETE is still retried before the next read', async () => {
  const net = transport();
  const owner = signIn('t1');
  await submitted(net, owner);
  attachDraft(owner, () => {});
  await settle();
  net.answer(new Response('{}', { status: 500 }));
  await settle();
  assert.deepEqual(net.sent, ['GET', 'PUT', 'DELETE', 'DELETE']);
  net.answer(gone());
  await settle();
  assert.deepEqual(net.sent.at(-1), 'GET');
});

test('P1: the post-create DELETE answer is dropped once another session is stored', async () => {
  const net = transport();
  const owner = signIn('t1');
  await submitted(net, owner);
  signIn('t2', 'other'); // Another tab replaces the stored session while the DELETE is pending.
  net.answer(gone());
  await settle();
  assert.equal(getDraftSnapshot().pendingDiscard, 'm:u', 'still unconfirmed for this session');
});

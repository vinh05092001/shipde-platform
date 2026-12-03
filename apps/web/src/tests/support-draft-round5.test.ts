import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  attachDraft,
  editDraft,
  getDraftSnapshot,
  ownedDraft,
  resetDraftStore,
} from '@/features/support/draft-store';

// FEAT-COM-08 B, review round 5 (D8): the owner is checked during render.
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
const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 2));
};
const TICKET = 'Không in được nhãn GHN';
const text = (subject: string) => ({ subject, description: '' });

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

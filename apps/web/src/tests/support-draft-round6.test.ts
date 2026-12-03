import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  attachDraft,
  discardSubmittedDraft,
  editDraft,
  flushDraft,
  getDraftSnapshot,
  resetDraftStore,
} from '@/features/support/draft-store';
import { EMPTY, step } from '@/features/support/draft-machine';

// FEAT-COM-08 B, review round 6 (D8): a DELETE names the version it discards, so a retry never
// erases a newer draft, and each user's unconfirmed post-create discard survives another's submit.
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
  const pending: Array<(r: Response | Error) => void> = [];
  globalThis.fetch = ((url: string, init: RequestInit) => {
    sent.push(`${init.method ?? 'GET'}${url.split('support_request')[1]}`);
    return new Promise<Response>((resolve, reject) =>
      pending.push((r) => (r instanceof Error ? reject(r) : resolve(r)))
    );
  }) as typeof fetch;
  return { sent, answer: (res: Response | Error) => pending.shift()!(res) };
}

const meta = { correlation_id: 'corr-1' };
const json = (status: number, body: object) => new Response(JSON.stringify(body), { status });
const none = () =>
  json(404, { error: { code: 'RESOURCE_NOT_FOUND', message: 'x', retryable: false }, meta });
const newer = (current_version: number) =>
  json(409, { error: { code: 'CONFLICT', message: 'x', retryable: false, current_version }, meta });
const gone = () => new Response(null, { status: 204 });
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
const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 2));
};
const TICKET = 'Không in được nhãn GHN';

/**
 * Signs in, reads nothing, types the ticket's text and saves it (200 as version 1), then creates
 * the ticket. `lost`: the ticket is created while the PUT is in flight and its connection fails.
 */
async function submitted(
  net: ReturnType<typeof transport>,
  owner: ReturnType<typeof signIn>,
  lost = false
) {
  attachDraft(owner, () => {});
  await settle();
  net.answer(none());
  await settle();
  editDraft({ subject: TICKET, description: '' });
  flushDraft(false);
  await settle();
  if (!lost) net.answer(draft(1, TICKET));
  await settle();
  discardSubmittedDraft(owner);
  if (lost) net.answer(new TypeError('connection lost'));
  await settle();
}

beforeEach(() => {
  local.clear();
  resetDraftStore();
});

test('P0: a retried post-create DELETE names its version and keeps a newer draft', async () => {
  const net = transport();
  const tabA = signIn('t1');
  await submitted(net, tabA);
  assert.deepEqual(net.sent, ['GET', 'PUT', 'DELETE?version=1']);
  // The same user signs in again in tab B (fresh token) and saves a new draft; tab A drops its 204.
  const again = signIn('t2');
  net.answer(gone());
  await settle();
  attachDraft(again, () => {});
  await settle();
  assert.deepEqual(net.sent.at(-1), 'DELETE?version=1', 'the retry carries the version');
  net.answer(newer(3)); // tab B's draft is newer: the server keeps it
  await settle();
  assert.deepEqual(net.sent.at(-1), 'GET');
  net.answer(draft(3, 'Tab B'));
  await settle();
  assert.equal(net.sent.length, 5, 'no further DELETE');
  assert.equal(getDraftSnapshot().offer?.draft.fields.subject, 'Tab B', 'offered, not erased');
  assert.deepEqual(getDraftSnapshot().pendingDiscard, {});
});

test("P0: the ticket's own save whose answer was lost is discarded at its version, never offered", async () => {
  const net = transport();
  const owner = signIn('t1');
  await submitted(net, owner, true);
  assert.deepEqual(net.sent, ['GET', 'PUT', 'DELETE']);
  net.answer(newer(1)); // the lost PUT landed first: version 1 holds the ticket's text
  await settle();
  attachDraft(signIn('t2'), () => {});
  await settle();
  assert.deepEqual(net.sent.at(-1), 'GET', 'reads before deciding');
  net.answer(draft(1, TICKET));
  await settle();
  assert.equal(getDraftSnapshot().offer, null);
  assert.deepEqual(net.sent.at(-1), 'DELETE?version=1');
  net.answer(gone());
  await settle();
  net.answer(none());
  await settle();
  assert.deepEqual(net.sent.slice(3), ['GET', 'DELETE?version=1', 'GET']);
  assert.equal(getDraftSnapshot().offer, null);
  assert.deepEqual(getDraftSnapshot().pendingDiscard, {});
});

test("P1: another user's submit keeps the first user's unconfirmed discard", async () => {
  const net = transport();
  await submitted(net, signIn('t1', 'alice'));
  net.answer(new Response('{}', { status: 500 })); // Alice's DELETE fails before committing
  await settle();
  await submitted(net, signIn('t2', 'bob'));
  net.answer(gone()); // Bob's DELETE succeeds
  await settle();
  assert.deepEqual(Object.keys(getDraftSnapshot().pendingDiscard), ['m:alice']);
  attachDraft(signIn('t3', 'alice'), () => {});
  await settle();
  assert.deepEqual(net.sent.at(-1), 'DELETE?version=1', 'her discard is retried before any read');
  net.answer(gone());
  await settle();
  net.answer(none());
  await settle();
  assert.equal(getDraftSnapshot().offer, null);
  assert.deepEqual(getDraftSnapshot().pendingDiscard, {});
});

test('P0: the prompt discards the offered version; a 409 reads the newer draft instead', () => {
  const offer = {
    kind: 'recover' as const,
    draft: { version: 2, fields: { subject: 'old', description: '' }, savedAt: 'x' },
  };
  const shown = { ...EMPTY, identity: 'm:u', attached: true, known: true, offer };
  const [sending, fx] = step(shown, { type: 'choose', choice: 'discard' });
  assert.deepEqual(fx, [{ type: 'discard', version: 2 }]);
  const [kept, reread] = step(sending, {
    type: 'discarded',
    answer: { kind: 'conflict', currentVersion: 3 },
  });
  assert.deepEqual(reread, [{ type: 'load', discardFirst: false }]);
  assert.deepEqual([kept.offer, kept.discard, kept.loading], [offer, 'idle', true]);
});

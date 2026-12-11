import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { saveDraft } from '@/features/support/draft-api';
import {
  attachDraft,
  draftSubmitted,
  editDraft,
  flushDraft,
  getDraftSnapshot,
  resetDraftStore,
} from '@/features/support/draft-store';

// FEAT-COM-08 B, review round 4 (D8): a PUT that lands after the post-create DELETE is refused by
// the server's tombstone (409 DRAFT_DISCARDED), so the client never deletes a draft it reads.
const WRITER = '0b9c2f4e-7a1d-4c3e-9f5a-2d6b8e1c4a7f';
const local = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => void local.set(k, v),
    removeItem: (k: string) => void local.delete(k),
  },
});
const signIn = (token: string, userId = 'u') => {
  local.set('shipde_session_ref', token);
  local.set('shipde_merchant', JSON.stringify({ id: 'm' }));
  return { token, merchantId: 'm', userId };
};

type Sent = { method: string; token: string; version?: number | null };
function transport() {
  const sent: Sent[] = [];
  const pending: Array<{ resolve: (r: Response) => void; reject: (e: Error) => void }> = [];
  globalThis.fetch = ((_url: unknown, init: RequestInit) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    const auth = (init.headers as Record<string, string>).Authorization ?? '';
    const token = auth.replace('Bearer ', '');
    sent.push({ method: init.method ?? 'GET', token, ...(body ? { version: body.version } : {}) });
    return new Promise<Response>((resolve, reject) => pending.push({ resolve, reject }));
  }) as typeof fetch;
  return {
    sent,
    methods: () => sent.map((s) => s.method),
    answer: (res: Response) => pending.shift()!.resolve(res),
    dropConnection: () => pending.shift()!.reject(new TypeError('Failed to fetch')),
  };
}

const meta = { correlation_id: 'corr-1' };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const none = () =>
  json(404, { error: { code: 'RESOURCE_NOT_FOUND', message: 'x', retryable: false }, meta });
const held = (extra: Record<string, unknown>) =>
  json(409, { error: { code: 'DRAFT_DISCARDED', message: 'x', retryable: false, ...extra }, meta });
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
const text = (subject: string) => ({ subject, description: '' });
// Lets queued requests and 0 ms timers (the immediate resend after a 409) run.
const settle = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 2));
};
const TICKET = 'Không in được nhãn GHN';

beforeEach(() => {
  local.clear();
  resetDraftStore();
});

test('DRAFT_DISCARDED decodes strictly: discarded_version, current_version null', async () => {
  const cases: Array<[Response, unknown]> = [
    [
      held({ current_version: null, discarded_version: 3, discarded_by_create: null }),
      { kind: 'tombstone', version: 3, createId: null },
    ],
    // Round 9 (D8): the create that wrote the tombstone, a UUID or null, and always present.
    [
      held({ current_version: null, discarded_version: 3, discarded_by_create: WRITER }),
      { kind: 'tombstone', version: 3, createId: WRITER },
    ],
    [held({ current_version: null, discarded_version: 3 }), { kind: 'failed' }],
    [
      held({ current_version: null, discarded_version: 3, discarded_by_create: 'create-1' }),
      { kind: 'failed' },
    ],
    [held({ current_version: null }), { kind: 'failed' }],
    [held({ current_version: 2, discarded_version: 3 }), { kind: 'failed' }],
    [held({ current_version: null, discarded_version: 0 }), { kind: 'failed' }],
    [held({ discarded_version: 3 }), { kind: 'failed' }],
  ];
  for (const [res, expected] of cases) {
    globalThis.fetch = (async () => res) as typeof fetch;
    const signal = new AbortController().signal;
    assert.deepEqual(await saveDraft('t', null, text('x'), WRITER, signal), expected);
  }
});

test('repro: after a lost PUT and the ticket, a fresh tab starts from the tombstone', async () => {
  const net = transport();
  const owner = signIn('t1');
  attachDraft(owner, () => {});
  await settle();
  net.answer(none());
  await settle();
  editDraft(text(TICKET));
  flushDraft(false);
  await settle();
  net.dropConnection(); // The PUT's answer is lost; the server may still apply it later.
  await settle();
  draftSubmitted(owner); // round 7: the create discarded the draft server-side, no DELETE
  await settle();
  // The late PUT is refused server-side, so a fresh tab (a new store) reads nothing.
  resetDraftStore();
  attachDraft(owner, () => {});
  await settle();
  net.answer(none());
  await settle();
  assert.equal(getDraftSnapshot().offer, null, 'nothing offered');
  editDraft(text('Đơn hàng bị trễ'));
  flushDraft(false);
  await settle();
  assert.deepEqual(net.sent.at(-1), { method: 'PUT', token: 't1', version: null });
  net.answer(held({ current_version: null, discarded_version: 2, discarded_by_create: null }));
  await settle();
  assert.deepEqual(net.sent.at(-1), { method: 'PUT', token: 't1', version: 2 }, 'resent at once');
  net.answer(draft(3, 'Đơn hàng bị trễ'));
  await settle();
  const s = getDraftSnapshot();
  assert.deepEqual([s.phase, s.version, s.offer], ['saved', 3, null]);
});

test('a second DRAFT_DISCARDED for the same action stops instead of looping', async () => {
  const net = transport();
  attachDraft(signIn('t1'), () => {});
  await settle();
  net.answer(none());
  await settle();
  editDraft(text('Đơn hàng bị trễ'));
  flushDraft(false);
  await settle();
  net.answer(held({ current_version: null, discarded_version: 2, discarded_by_create: null }));
  await settle();
  net.answer(held({ current_version: null, discarded_version: 3, discarded_by_create: null }));
  await settle();
  assert.equal(net.methods().filter((m) => m === 'PUT').length, 2);
  assert.deepEqual([getDraftSnapshot().retry, getDraftSnapshot().phase], ['stopped', 'failed']);
});

test('P0: a draft read after a created ticket is offered, never deleted by the client', async () => {
  const net = transport();
  const owner = signIn('t1');
  attachDraft(owner, () => {});
  await settle();
  net.answer(none());
  await settle();
  editDraft(text(TICKET));
  flushDraft(false);
  await settle();
  net.dropConnection();
  await settle();
  draftSubmitted(owner);
  await settle();
  // Another tab of the same user saved the same text as a new draft after the discard.
  attachDraft(owner, () => {});
  await settle();
  net.answer(draft(4, TICKET));
  await settle();
  assert.equal(net.methods().filter((m) => m === 'DELETE').length, 0, 'the client sends none');
  assert.equal(getDraftSnapshot().offer?.kind, 'recover');
});

test('P1: no write goes out with a token that is no longer the stored session', async () => {
  const net = transport();
  const owner = signIn('t1');
  attachDraft(owner, () => {});
  await settle();
  net.answer(none());
  await settle();
  editDraft(text(TICKET));
  flushDraft(false);
  await settle();
  net.dropConnection();
  await settle();
  draftSubmitted(owner);
  await settle();
  attachDraft(owner, () => {});
  await settle();
  // Another tab signs in as another user while this read is unanswered.
  signIn('t2', 'other');
  net.answer(draft(4, TICKET));
  await settle();
  assert.deepEqual(net.methods(), ['GET', 'PUT', 'GET'], 'nothing sent after the read');
  assert.ok(net.sent.every((s) => s.token === 't1'));
  assert.equal(getDraftSnapshot().offer, null, 'the answer is dropped');
});

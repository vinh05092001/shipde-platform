import * as assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import {
  attachDraft,
  discardSubmittedDraft,
  editDraft,
  flushDraft,
  getDraftSnapshot,
  resetDraftStore,
  SUBMIT_RECHECK_MS,
} from '@/features/support/draft-store';
import {
  rememberSubmitted,
  resetSubmittedGuard,
  SUBMITTED_WINDOW_MS,
  wasSubmitted,
} from '@/features/support/submitted-guard';

// FEAT-COM-08 B, review round 3: a PUT whose connection is lost may land after the post-create
// DELETE and recreate the draft; the submitted ticket's text must still never be offered.
const local = new Map<string, string>();
const tab = new Map<string, string>();
const storage = (map: Map<string, string>) => ({
  getItem: (k: string) => map.get(k) ?? null,
  setItem: (k: string, v: string) => void map.set(k, v),
  removeItem: (k: string) => void map.delete(k),
});
Object.assign(globalThis, { localStorage: storage(local), sessionStorage: storage(tab) });

const signIn = (token: string, userId = 'u') => {
  local.set('shipde_token', token);
  local.set('shipde_merchant', JSON.stringify({ id: 'm' }));
  return { token, merchantId: 'm', userId };
};
const meta = { correlation_id: 'corr-1' };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const none = () =>
  json(404, { error: { code: 'RESOURCE_NOT_FOUND', message: 'x', retryable: false }, meta });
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
const settle = async () => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};
const TICKET = 'Không in được nhãn GHN';

type Pending = { resolve: (res: Response) => void; reject: (error: Error) => void };
function transport() {
  const sent: Array<{ method: string; version?: number | null }> = [];
  const pending: Pending[] = [];
  globalThis.fetch = ((_url: unknown, init: RequestInit) => {
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    sent.push({ method: init.method ?? 'GET', ...(body ? { version: body.version } : {}) });
    return new Promise<Response>((resolve, reject) => pending.push({ resolve, reject }));
  }) as typeof fetch;
  const next = () => pending.shift()!;
  return {
    sent,
    methods: () => sent.map((s) => s.method),
    answer: (res: Response) => next().resolve(res),
    dropConnection: () => next().reject(new TypeError('Failed to fetch')),
  };
}

/** Typed text, its first PUT (version null) lost on the wire, then the ticket is created. */
async function submitAfterLostPut(net: ReturnType<typeof transport>) {
  const owner = signIn('t1');
  attachDraft(owner, () => {});
  await settle();
  net.answer(none());
  await settle();
  editDraft(text(TICKET));
  flushDraft(false);
  await settle();
  assert.deepEqual(net.sent.at(-1), { method: 'PUT', version: null });
  net.dropConnection();
  await settle();
  const cancel = discardSubmittedDraft(owner);
  await settle();
  assert.equal(net.methods().at(-1), 'DELETE');
  net.answer(new Response(null, { status: 204 }));
  await settle();
  return { owner, cancel };
}

beforeEach(() => {
  local.clear();
  tab.clear();
  resetDraftStore();
  mock.timers.enable({ apis: ['setTimeout'] });
});
afterEach(() => mock.timers.reset());

test('repro: late PUT recreates the draft after the DELETE; reopening offers nothing', async () => {
  const net = transport();
  const { owner, cancel } = await submitAfterLostPut(net);
  cancel();
  // The server applies the lost PUT now (version null after the tombstone: a new draft).
  attachDraft(owner, () => {});
  await settle();
  assert.equal(net.methods().at(-1), 'GET');
  net.answer(draft(3, TICKET));
  await settle();
  assert.equal(net.methods().at(-1), 'DELETE', 'the recreated draft is deleted');
  net.answer(new Response(null, { status: 204 }));
  await settle();
  const s = getDraftSnapshot();
  assert.equal(s.offer, null, 'the submitted text is never offered');
  assert.equal(s.values.subject, '');
  assert.equal(s.known, true);
  assert.equal(s.version, null);
  assert.ok(!(tab.get('shipde_support_submitted') ?? '').includes('GHN'), 'no text in storage');
});

test('after a lost PUT one follow-up read deletes a reappearing draft, once', async () => {
  const net = transport();
  await submitAfterLostPut(net);
  const before = net.sent.length;
  mock.timers.tick(SUBMIT_RECHECK_MS);
  await settle();
  assert.deepEqual(net.methods().slice(before), ['GET']);
  net.answer(draft(3, TICKET));
  await settle();
  assert.deepEqual(net.methods().slice(before), ['GET', 'DELETE']);
  net.answer(new Response(null, { status: 204 }));
  await settle();
  mock.timers.tick(SUBMIT_RECHECK_MS * 10);
  await settle();
  assert.equal(net.sent.length, before + 2, 'bounded: one follow-up only');
});

test('the follow-up is cancelled when the page unmounts, and skipped without a lost PUT', async () => {
  const net = transport();
  const { cancel } = await submitAfterLostPut(net);
  const before = net.sent.length;
  cancel();
  mock.timers.tick(SUBMIT_RECHECK_MS);
  await settle();
  assert.equal(net.sent.length, before);

  resetDraftStore();
  const owner = signIn('t2');
  attachDraft(owner, () => {});
  await settle();
  net.answer(none());
  await settle();
  editDraft(text('Đơn hàng bị trễ'));
  flushDraft(false);
  await settle();
  net.answer(draft(1, 'Đơn hàng bị trễ'));
  await settle();
  discardSubmittedDraft(owner);
  await settle();
  net.answer(new Response(null, { status: 204 }));
  await settle();
  const settled = net.sent.length;
  mock.timers.tick(SUBMIT_RECHECK_MS);
  await settle();
  assert.equal(net.sent.length, settled, 'a confirmed PUT needs no follow-up');
});

test('another user of the shop is offered their own draft with the same text', async () => {
  const net = transport();
  await submitAfterLostPut(net);
  resetDraftStore();
  rememberSubmitted('m:u', [text(TICKET)]);
  attachDraft(signIn('t9', 'other'), () => {});
  await settle();
  net.answer(draft(4, TICKET));
  await settle();
  assert.equal(getDraftSnapshot().offer?.kind, 'recover');
  assert.equal(net.methods().at(-1), 'GET', 'nothing deleted');
});

test('a different text is offered normally', async () => {
  const net = transport();
  const { owner, cancel } = await submitAfterLostPut(net);
  cancel();
  attachDraft(owner, () => {});
  await settle();
  net.answer(draft(4, 'Một vấn đề khác'));
  await settle();
  assert.equal(getDraftSnapshot().offer?.kind, 'recover');
  assert.equal(getDraftSnapshot().offer?.draft.fields.subject, 'Một vấn đề khác');
  assert.equal(net.methods().at(-1), 'GET');
});

test('the guard ends with its window and survives a reload of the tab', () => {
  const realNow = Date.now;
  try {
    const t0 = 1_800_000_000_000;
    Date.now = () => t0;
    rememberSubmitted('m:u', [text(TICKET), text('')]);
    assert.equal(wasSubmitted('m:u', text(TICKET)), true);
    assert.equal(wasSubmitted('m:u2', text(TICKET)), false, 'another owner');
    assert.equal(wasSubmitted('m:u', text('')), false, 'blank text is never remembered');
    // A reload keeps sessionStorage but not module memory.
    const kept = tab.get('shipde_support_submitted');
    resetSubmittedGuard();
    tab.set('shipde_support_submitted', kept!);
    assert.equal(wasSubmitted('m:u', text(TICKET)), true, 'sessionStorage restores the guard');
    Date.now = () => t0 + SUBMITTED_WINDOW_MS - 1;
    assert.equal(wasSubmitted('m:u', text(TICKET)), true);
    Date.now = () => t0 + SUBMITTED_WINDOW_MS;
    assert.equal(wasSubmitted('m:u', text(TICKET)), false, 'expired window');
    tab.set('shipde_support_submitted', '[{"h":"not-a-hash","at":0},7]');
    Date.now = () => t0;
    assert.equal(wasSubmitted('m:u', text(TICKET)), false, 'off-shape storage is ignored');
  } finally {
    Date.now = realNow;
  }
});

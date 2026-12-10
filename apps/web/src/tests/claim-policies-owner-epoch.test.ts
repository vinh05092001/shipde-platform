import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  FRESH,
  draftSnapshot,
  registerDraftScreen,
  resetDraftStore,
  submitDraft,
  type CreateState,
  type DraftHandlers,
} from '@/features/claim-policies/create-draft-store';
import { loadAuthorAccess } from '@/features/claim-policies/create-draft-api';
import { createDraftCommand } from '@/features/claim-policies/draft-command';
import { sessionRequest, type SessionAnswer } from '@/features/claim-policies/session-request';
import { deriveDraftView } from '@/features/claim-policies/draft-view';

// FEAT-CLP-01 Slice B2, review round 8 (D22): another tab switches to shop B (or token T2) and back
// to A before this tab handles either `storage` event. Both handlers then see A stored, but an
// owner change happened during the request, so it ends as `replaced`: a 201 is never applied to the
// store, nothing refreshes, and only the mounted sender is shown the outcome.
const storage = new Map<string, string>();
const events = new EventTarget();
Object.assign(globalThis, {
  window: {
    localStorage: { getItem: (k: string) => storage.get(k) ?? null },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
  },
});

const A = { token: 'T', merchantId: 'shop-A' };
const shopJson = (id: string, name = 'Shop') => JSON.stringify({ id, name });

/** Another tab writes `key`; the event is queued and only dispatched by `deliver()`. */
const queued: Event[] = [];
function otherTabSets(key: string, value: string) {
  const oldValue = storage.get(key) ?? null;
  storage.set(key, value);
  queued.push(Object.assign(new Event('storage'), { key, oldValue, newValue: value }));
}
function deliver() {
  for (const event of queued.splice(0)) events.dispatchEvent(event);
}
/** A, B, A from another tab: both writes land before this tab handles either event. */
function switchAwayAndBack(kind: 'shop' | 'token') {
  if (kind === 'shop') {
    otherTabSets('shipde_merchant', shopJson('shop-B'));
    otherTabSets('shipde_merchant', shopJson('shop-A'));
  } else {
    otherTabSets('shipde_session_ref', 'T2');
    otherTabSets('shipde_session_ref', 'T');
  }
}

function stalled(status: number) {
  let release: (text: string) => void = () => {};
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      release = (text) => {
        if (cancelled) return;
        controller.enqueue(new TextEncoder().encode(text));
        controller.close();
      };
    },
    cancel() {
      cancelled = true;
    },
  });
  const response = new Response(body, { status, headers: { 'x-correlation-id': `h-${status}` } });
  return { response, release: (t: string) => release(t), cancelled: () => cancelled };
}

const PENDING = Symbol('pending');
const settledSoon = <T>(p: Promise<T>) =>
  Promise.race([p, new Promise<typeof PENDING>((r) => setTimeout(r, 30, PENDING))]);

const made = createDraftCommand({
  carrier_code: 'GHTK',
  claim_category: 'LOST',
  trigger_event: 'PICKED_UP',
  deadline_days: '30',
  evidence_requirements: ['PACKING_VIDEO'],
  source_reference: 'Hợp đồng GHTK 2026, điều 7',
  effective_from: '2026-12-01',
  effective_to: '',
});
assert.ok(made);
const command = made;
const created = JSON.stringify({
  data: {
    id: '00000000-0000-4000-8000-000000000001',
    carrier_code: 'GHTK',
    claim_category: 'LOST',
    version: 1,
    status: 'DRAFT',
    trigger_event: 'PICKED_UP',
    deadline_days: 30,
    evidence_requirements: ['PACKING_VIDEO'],
    source_reference: 'Hợp đồng GHTK 2026, điều 7',
    effective_from: '2026-12-01',
    effective_to: null,
    created_by: '11111111-1111-4111-8111-111111111111',
    created_at: '2026-12-02T03:00:00.000Z',
    submitted_by: null,
    submitted_at: null,
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
  },
  meta: { correlation_id: 'c-201' },
});

beforeEach(() => {
  resetDraftStore();
  queued.length = 0;
  storage.clear();
  storage.set('shipde_session_ref', 'T');
  storage.set('shipde_merchant', shopJson('shop-A'));
});

for (const kind of ['shop', 'token'] as const) {
  test(`sessionRequest: ${kind} A→B→A during the body read ends it as replaced`, async () => {
    const answer = stalled(201);
    globalThis.fetch = async () => answer.response;
    const request = sessionRequest(A, '/x', { signal: new AbortController().signal });
    assert.equal(await settledSoon(request), PENDING);
    switchAwayAndBack(kind);
    deliver();
    answer.release(created);
    assert.equal(((await settledSoon(request)) as SessionAnswer).outcome, 'replaced');
    assert.equal(answer.cancelled(), true);
  });

  test(`sessionRequest: ${kind} A→B→A before the status line is replaced`, async () => {
    const answer = stalled(201);
    globalThis.fetch = async () => {
      switchAwayAndBack(kind);
      deliver();
      return answer.response;
    };
    const seen: number[] = [];
    const request = sessionRequest(A, '/x', {
      signal: new AbortController().signal,
      onStatus: (s) => seen.push(s),
    });
    assert.equal(((await settledSoon(request)) as SessionAnswer).outcome, 'replaced');
    assert.deepEqual(seen, []);
  });

  test(`loadAuthorAccess: ${kind} A→B→A while /me and /roles are pending is replaced`, async () => {
    const pending: ReturnType<typeof stalled>[] = [];
    globalThis.fetch = async () => {
      const answer = stalled(200);
      pending.push(answer);
      return answer.response;
    };
    const access = loadAuthorAccess(A, new AbortController().signal);
    assert.equal(await settledSoon(access), PENDING);
    switchAwayAndBack(kind);
    deliver();
    assert.deepEqual(await settledSoon(access), { access: 'replaced' });
  });

  test(`store: ${kind} A→B→A during a 201 body read never applies it`, async () => {
    const answer = stalled(201);
    globalThis.fetch = async () => answer.response;
    const seen = { written: [] as boolean[], detached: [] as CreateState[] };
    const sender: DraftHandlers = {
      onSessionInvalid: () => assert.fail('no logout'),
      onWritten: (w) => seen.written.push(w),
      onDetached: (s) => seen.detached.push(s),
    };
    const off = registerDraftScreen(A, sender);
    const sending = submitDraft(A, command, FRESH, sender);
    await new Promise((r) => setTimeout(r, 20));
    switchAwayAndBack(kind);
    deliver();
    answer.release(created);
    await sending;
    off();
    assert.deepEqual(seen.written, []);
    assert.equal(draftSnapshot(A), FRESH);
    const shown = seen.detached.at(-1);
    assert.ok(shown);
    assert.equal(shown.created, null);
    assert.equal(shown.locked?.kind, 'replaced');
    assert.equal(shown.uncertain, true);
  });
}

test('store: a held command is dropped after A→B→A, never resent under A', async () => {
  globalThis.fetch = async () => new Response('{}', { status: 503 });
  const sender: DraftHandlers = {
    onSessionInvalid: () => {},
    onWritten: () => {},
    onDetached: () => {},
  };
  const off = registerDraftScreen(A, sender);
  await submitDraft(A, command, FRESH, sender);
  assert.equal(draftSnapshot(A).command, command);
  switchAwayAndBack('shop');
  deliver();
  assert.equal(draftSnapshot(A), FRESH);
  off();
});

test('control: a storage event with the same owner (shop renamed) keeps the 201', async () => {
  const answer = stalled(201);
  globalThis.fetch = async () => answer.response;
  const written: boolean[] = [];
  const sender: DraftHandlers = {
    onSessionInvalid: () => assert.fail('no logout'),
    onWritten: (w) => written.push(w),
    onDetached: () => assert.fail('not detached'),
  };
  const off = registerDraftScreen(A, sender);
  const sending = submitDraft(A, command, FRESH, sender);
  await new Promise((r) => setTimeout(r, 20));
  otherTabSets('shipde_merchant', shopJson('shop-A', 'Renamed'));
  deliver();
  answer.release(created);
  await sending;
  off();
  assert.deepEqual(written, [true]);
  assert.equal(draftSnapshot(A).created?.correlationId, 'c-201');
});

// Review round 9 (D22): the POST fails before any response headers (fetch rejects) after an
// A→B→A switch. The epoch moved, so the outcome is a replaced session with the draft possibly
// created, never `unavailable` with a "Thử lại" for a command the store no longer holds.
const retryOffered = (state: CreateState) =>
  deriveDraftView({ state, permission: 'allowed', ownerMatch: true, open: true }).canRetry;
/** A POST that stays pending until the test settles it (resolve or reject). */
function heldFetch() {
  const held = { settle: (_: Response | Error) => {} };
  globalThis.fetch = () =>
    new Promise<Response>((ok, fail) => {
      held.settle = (r) => (r instanceof Error ? fail(r) : ok(r));
    });
  return held;
}
const senderLog = (detached: CreateState[], written: boolean[] = []): DraftHandlers => ({
  onSessionInvalid: () => assert.fail('no logout'),
  onWritten: (w) => written.push(w),
  onDetached: (s) => detached.push(s),
});

for (const kind of ['shop', 'token'] as const) {
  test(`sessionRequest: ${kind} A→B→A then a network failure is replaced (sent)`, async () => {
    globalThis.fetch = async () => {
      switchAwayAndBack(kind);
      deliver();
      throw new TypeError('Failed to fetch');
    };
    const answer = await sessionRequest(A, '/x', { signal: new AbortController().signal });
    assert.deepEqual([answer.outcome, answer.status, answer.sent], ['replaced', null, true]);
  });

  test(`store: ${kind} A→B→A then a network failure locks as replaced, no retry`, async () => {
    const held = heldFetch();
    const [detached, written]: [CreateState[], boolean[]] = [[], []];
    const sender = senderLog(detached, written);
    const off = registerDraftScreen(A, sender);
    const sending = submitDraft(A, command, FRESH, sender);
    await new Promise((r) => setTimeout(r, 20));
    switchAwayAndBack(kind);
    deliver();
    held.settle(new TypeError('Failed to fetch'));
    await sending;
    off();
    assert.deepEqual(written, []);
    assert.equal(draftSnapshot(A), FRESH);
    const shown = detached.at(-1);
    assert.ok(shown);
    assert.deepEqual(
      [shown.locked?.kind, shown.error?.kind, shown.uncertain],
      ['replaced', 'replaced', true]
    );
    assert.equal(retryOffered(shown), false);
  });
}

test('store: a detached outcome that still holds a command never offers a retry', async () => {
  // Same class: the slot is dropped without an owner change (the reset seam) while the POST is in
  // flight, then a 503 arrives for the still-stored owner: the store no longer holds the command.
  const held = heldFetch();
  const detached: CreateState[] = [];
  const sender = senderLog(detached);
  registerDraftScreen(A, sender);
  const sending = submitDraft(A, command, FRESH, sender);
  await new Promise((r) => setTimeout(r, 20));
  resetDraftStore();
  registerDraftScreen(A, sender);
  held.settle(new Response('{}', { status: 503 }));
  await sending;
  const shown = detached.at(-1);
  assert.ok(shown);
  assert.equal(retryOffered(shown), false);
});

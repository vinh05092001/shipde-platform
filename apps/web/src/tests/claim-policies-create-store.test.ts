import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  FRESH,
  discardDraft,
  draftSnapshot,
  registerDraftScreen,
  resetDraftStore,
  retryDraft,
  submitDraft,
  type CreateState,
  type DraftHandlers,
} from '@/features/claim-policies/create-draft-store';
import { createDraftCommand, type DraftCommand } from '@/features/claim-policies/draft-command';

// FEAT-CLP-01 Slice B2, review round 5 (D22): the held create command lives in module memory bound
// to the token AND shop that created it, so no unmount loses it and no other session sends it.
const storage = new Map<string, string>();
Object.assign(globalThis, {
  window: {
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  },
});

const sent: { auth: string | null; body: string }[] = [];
let answer = () => new Response('{}', { status: 503 });
globalThis.fetch = (async (_url: string, init: RequestInit) => {
  const headers = init.headers as Record<string, string>;
  sent.push({ auth: headers.Authorization ?? null, body: String(init.body) });
  return answer();
}) as typeof fetch;

function signIn(token: string, merchantId: string) {
  storage.set('shipde_token', token);
  storage.set('shipde_merchant', JSON.stringify({ id: merchantId, name: 'Shop' }));
}

function handlers() {
  const seen = { written: [] as boolean[], detached: [] as CreateState[], logout: [] as string[] };
  const h: DraftHandlers = {
    onSessionInvalid: (id) => seen.logout.push(id),
    onWritten: (made) => seen.written.push(made),
    onDetached: (s) => seen.detached.push(s),
  };
  return { h, seen };
}

const command = (): DraftCommand => {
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
  return made;
};

beforeEach(() => {
  resetDraftStore();
  storage.clear();
  sent.length = 0;
  answer = () => new Response('{}', { status: 503 });
  signIn('token-a', 'shop-1');
});

test('an unknown outcome stays held for the same session after its screen unmounts', async () => {
  const { h, seen } = handlers();
  const unregister = registerDraftScreen('token-a', h);
  const held = command();
  await submitDraft('token-a', held, FRESH, h);
  unregister(); // the list's 403 or an AppShell remount drops the screen
  const after = draftSnapshot('token-a');
  assert.equal(after.command, held);
  assert.equal(after.uncertain, true);
  assert.equal(after.error?.kind, 'unavailable');
  assert.deepEqual(seen.written, [false]);

  // A new screen retries: exactly the same body, same session.
  const { h: next } = handlers();
  registerDraftScreen('token-a', next);
  await retryDraft(after, next);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].body, sent[0].body);
  assert.equal(sent[1].auth, 'Bearer token-a');
});

test('another shop under a new sign-in drops the held command and never sends it', async () => {
  const { h, seen } = handlers();
  const held = command();
  await submitDraft('token-a', held, FRESH, h);
  signIn('token-b', 'shop-2');
  assert.equal(draftSnapshot('token-a'), FRESH);
  assert.equal(draftSnapshot('token-b'), FRESH);
  // The old screen's retry is refused before anything is sent.
  const owner = { token: 'token-a', merchantId: 'shop-1' };
  await retryDraft({ ...FRESH, command: held, uncertain: true, owner }, h);
  assert.equal(sent.length, 1);
  assert.equal(seen.detached.at(-1)?.locked?.kind, 'replaced');
});

test('the same token with another shop id is another owner', async () => {
  const { h } = handlers();
  await submitDraft('token-a', command(), FRESH, h);
  storage.set('shipde_merchant', JSON.stringify({ id: 'shop-9' }));
  assert.equal(draftSnapshot('token-a'), FRESH);
});

test('a sign-out drops the held command', async () => {
  const { h } = handlers();
  await submitDraft('token-a', command(), FRESH, h);
  storage.delete('shipde_token');
  assert.equal(draftSnapshot('token-a'), FRESH);
  signIn('token-a', 'shop-1');
  assert.equal(draftSnapshot('token-a'), FRESH);
});

test('discard gives up a held command; a 400 settles one', async () => {
  const { h } = handlers();
  await submitDraft('token-a', command(), FRESH, h);
  discardDraft('token-a');
  assert.equal(draftSnapshot('token-a').command, null);
  answer = () =>
    new Response(JSON.stringify({ error: { code: 'VALIDATION_ERROR' }, meta: {} }), {
      status: 400,
    });
  await submitDraft('token-a', command(), FRESH, h);
  const settled = draftSnapshot('token-a');
  assert.equal(settled.command, null);
  assert.equal(settled.uncertain, false);
});

test('a 401 for the stored token logs out through the mounted screen', async () => {
  const { h, seen } = handlers();
  registerDraftScreen('token-a', h);
  answer = () =>
    new Response(JSON.stringify({ meta: { correlation_id: 'corr-401' } }), { status: 401 });
  await submitDraft('token-a', command(), FRESH, handlers().h);
  assert.deepEqual(seen.logout, ['corr-401']);
});

// Review round 6 (D22): a retry compares the token AND shop recorded with the command against the
// stored session at the moment of sending, never only the token after the slot was dropped.
test('a stale retry after a shop change under the same token sends nothing and locks', async () => {
  const { h, seen } = handlers();
  registerDraftScreen('token-a', h);
  await submitDraft('token-a', command(), FRESH, h);
  const view = draftSnapshot('token-a'); // what the old form still shows
  assert.deepEqual(view.owner, { token: 'token-a', merchantId: 'shop-1' });
  storage.set('shipde_merchant', JSON.stringify({ id: 'shop-2' }));
  await retryDraft(view, h); // clicked before the form re-rendered
  assert.equal(sent.length, 1);
  const shown = seen.detached.at(-1);
  assert.equal(shown?.locked?.kind, 'replaced');
  assert.equal(shown?.command, view.command);
  assert.equal(shown?.uncertain, true);
  // Same for a retry after the slot was already dropped by a render.
  assert.equal(draftSnapshot('token-a'), FRESH);
  await retryDraft(view, h);
  assert.equal(sent.length, 1);
});

test('dropping a held command tells its screens it is replaced, never sends it', async () => {
  const { h, seen } = handlers();
  registerDraftScreen('token-a', h);
  await submitDraft('token-a', command(), FRESH, h);
  storage.set('shipde_merchant', JSON.stringify({ id: 'shop-2' }));
  assert.equal(draftSnapshot('token-a'), FRESH);
  await new Promise<void>((done) => queueMicrotask(done));
  assert.equal(seen.detached.at(-1)?.locked?.kind, 'replaced');
  assert.equal(seen.detached.at(-1)?.uncertain, true);
  assert.equal(sent.length, 1);
});

test('a 403 on retry after an unknown outcome keeps the command uncertain and locks', async () => {
  const { h } = handlers();
  await submitDraft('token-a', command(), FRESH, h);
  answer = () =>
    new Response(
      JSON.stringify({ error: { code: 'FORBIDDEN' }, meta: { correlation_id: 'c-403' } }),
      {
        status: 403,
      }
    );
  await retryDraft(draftSnapshot('token-a'), h);
  const after = draftSnapshot('token-a');
  assert.equal(after.uncertain, true);
  assert.ok(after.command);
  assert.equal(after.locked?.kind, 'forbidden');
  // Locked: a further retry sends nothing.
  await retryDraft(after, h);
  assert.equal(sent.length, 2);
});

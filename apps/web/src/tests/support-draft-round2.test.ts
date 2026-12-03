import * as assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { DraftAnswer, ServerDraft } from '@/features/support/draft-api';
import {
  choices,
  EMPTY,
  step,
  type DraftEvent,
  type DraftSnapshot,
} from '@/features/support/draft-machine';
import {
  attachDraft,
  discardSubmittedDraft,
  editDraft,
  flushDraft,
  getDraftSnapshot,
  resetDraftStore,
} from '@/features/support/draft-store';

// FEAT-COM-08 B, review round 2: the four exact repros (machine and store with a held transport).
const storage = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
    removeItem: (k: string) => void storage.delete(k),
  },
});
const signIn = (token: string) => {
  storage.set('shipde_token', token);
  storage.set('shipde_merchant', JSON.stringify({ id: 'm' }));
  return { token, merchantId: 'm', userId: 'u' };
};
const meta = { correlation_id: 'corr-1' };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const settle = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};
const text = (subject: string) => ({ subject, description: '' });
const server = (version: number, subject: string): ServerDraft => ({
  version,
  fields: text(subject),
  savedAt: '2026-12-02T03:04:05.000Z',
});
const run = (s: DraftSnapshot, ...events: DraftEvent[]) => {
  let fx: ReturnType<typeof step>[1] = [];
  const all: typeof fx = [];
  for (const event of events) {
    [s, fx] = step(s, event);
    all.push(...fx);
  }
  return { s, fx, all };
};
const typed = (over: Partial<DraftSnapshot> = {}): DraftSnapshot => ({
  ...EMPTY,
  identity: 'm:u',
  attached: true,
  known: true,
  values: text('mine'),
  version: 1,
  dirty: true,
  ...over,
});

beforeEach(() => {
  storage.clear();
  resetDraftStore();
});

test('repro 1: the post-create DELETE waits for the answer of the PUT already sent', async () => {
  const sent: string[] = [];
  const answers: Array<(res: Response) => void> = [];
  // The transport behaves like fetch: an abort rejects at once, the server still has the PUT.
  globalThis.fetch = ((_url: unknown, init: RequestInit) => {
    sent.push(init.method ?? 'GET');
    return new Promise<Response>((resolve, reject) => {
      answers.push(resolve);
      init.signal?.addEventListener('abort', () => reject(new DOMException('x', 'AbortError')));
    });
  }) as typeof fetch;
  const owner = signIn('t1');
  attachDraft(owner, () => {});
  await settle();
  answers.shift()!(
    json(404, { error: { code: 'RESOURCE_NOT_FOUND', message: 'x', retryable: false }, meta })
  );
  await settle();
  editDraft(text('Không in được nhãn'));
  flushDraft(false);
  await settle();
  assert.deepEqual(sent, ['GET', 'PUT']);
  discardSubmittedDraft(owner);
  await settle();
  assert.deepEqual(sent, ['GET', 'PUT'], 'no DELETE before the PUT is answered');
  answers.shift()!(
    json(200, {
      data: {
        form_key: 'support_request',
        version: 1,
        fields: text('Không in được nhãn'),
        saved_at: '2026-12-02T03:04:05.000Z',
        expires_at: '2026-12-09T03:04:05.000Z',
      },
      meta,
    })
  );
  await settle();
  assert.deepEqual(sent, ['GET', 'PUT', 'DELETE']);
  answers.shift()!(new Response(null, { status: 204 }));
  await settle();
  assert.deepEqual(getDraftSnapshot().pendingDiscard, {});
});

test('repro 2: a 403 on the recovery discard leaves the prompt actionable', () => {
  const recover = { kind: 'recover' as const, draft: server(2, 'old') };
  const blank = typed({ offer: recover, values: text(''), dirty: false, version: null });
  const refused = run(
    blank,
    { type: 'choose', choice: 'discard' },
    {
      type: 'discarded',
      answer: { kind: 'forbidden' },
    }
  ).s;
  assert.equal(refused.blocked, true);
  assert.equal(refused.offer, recover);
  const restored = run(refused, { type: 'choose', choice: 'restore' });
  assert.equal(restored.s.offer, null, 'restore closes the prompt');
  assert.equal(restored.s.values.subject, 'old');
  const dropped = run(refused, { type: 'choose', choice: 'discard' });
  assert.equal(dropped.s.offer, null, 'discard closes the prompt');
  assert.deepEqual(dropped.fx, [], 'nothing more is sent after a 403');
});

test('repro 3: one automatic retry across 409 null -> 409 null -> GET 404', () => {
  const sent = text('mine');
  const nul: DraftAnswer = { kind: 'conflict', currentVersion: null };
  let s = typed({ inFlight: true });
  const r1 = run(s, { type: 'saved', sent, answer: nul }, { type: 'tick' });
  assert.equal(r1.all.filter((e) => e.type === 'save').length, 1, 'the one retry');
  s = r1.s;
  const r2 = run(s, { type: 'saved', sent, answer: nul });
  s = r2.s;
  if (r2.fx.some((e) => e.type === 'load')) {
    s = run(s, { type: 'loaded', answer: { kind: 'none' } }).s;
  }
  const r3 = run(s, { type: 'tick' });
  assert.equal(r3.fx.filter((e) => e.type === 'save').length, 0, 'no third PUT without the user');
  assert.equal(r3.s.phase, 'failed');
  assert.equal(r3.s.values.subject, 'mine');
  const again = run(r3.s, { type: 'edit', values: text('mine!') }, { type: 'tick' });
  assert.equal(again.fx.filter((e) => e.type === 'save').length, 1, 'a new keystroke may send');
});

test('repro 4: a 200 echoing other text is not a confirmation and nothing is forgotten', () => {
  const sent = text('Không in được nhãn');
  const s = typed({ inFlight: true, values: sent, left: true });
  const other: DraftAnswer = { kind: 'draft', draft: server(2, 'something else') };
  const { s: after, fx } = run(s, { type: 'saved', sent, answer: other });
  assert.equal(after.values.subject, 'Không in được nhãn', 'the local copy is kept');
  assert.equal(after.dirty, true);
  assert.equal(after.phase, 'failed');
  assert.equal(after.version, 1, 'the base does not move');
  assert.ok(!fx.some((e) => e.type === 'forget'));
});

test('every state x choice: the prompt enables exactly the choices the machine takes', () => {
  const recover = { kind: 'recover' as const, draft: server(2, 'old') };
  const conflict = { kind: 'conflict' as const, draft: server(5, 'theirs') };
  let actionable = 0;
  for (const offer of [null, recover, conflict])
    for (const discard of ['idle', 'sending', 'failed'] as const)
      for (const blocked of [false, true])
        for (const attached of [false, true])
          for (const loading of [false, true])
            for (const retry of ['ready', 'used', 'stopped'] as const) {
              const s = Object.freeze(
                typed({ offer, discard, blocked, attached, loading, retry, known: !loading })
              );
              const live = choices(s);
              for (const choice of ['restore', 'keep', 'discard'] as const) {
                const [n, fx] = step(s, { type: 'choose', choice });
                const taken = n !== s || fx.length > 0;
                const where = JSON.stringify({
                  offer: offer?.kind,
                  discard,
                  blocked,
                  attached,
                  loading,
                  retry,
                  choice,
                });
                assert.equal(taken, live.includes(choice), where);
              }
              // An open prompt the user can reach always has an exit that closes it or sends it.
              if (offer && attached && discard !== 'sending') {
                actionable += 1;
                const exits = live.map((choice) => step(s, { type: 'choose', choice }));
                assert.ok(
                  exits.some(([n, fx]) => n.offer === null || fx.length > 0),
                  'exit'
                );
                assert.ok(
                  exits.some(([n]) => n.offer === null),
                  'a choice closes the prompt'
                );
              }
            }
  assert.ok(actionable > 0);
});

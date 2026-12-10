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
  type DraftOwner,
} from '@/features/claim-policies/create-draft-store';
import { createDraftCommand } from '@/features/claim-policies/draft-command';

// FEAT-CLP-01 Slice B2, review round 7 (D22): an outcome that answers after an owner change (the
// same token under another shop, or another token) is shown only by the screen that sent it, while
// it is mounted; no other screen hears it, nothing refreshes or logs out, and the store keeps
// nothing. The table: owner change × outcome × when it changed × which screens are mounted.
const storage = new Map<string, string>();
Object.assign(globalThis, {
  window: {
    localStorage: { getItem: (k: string) => storage.get(k) ?? null },
    addEventListener: () => {},
    removeEventListener: () => {},
  },
});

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
const policy = {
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
};

const BODY: Record<number, unknown> = {
  201: { data: policy, meta: { correlation_id: 'c-201' } },
  400: { error: { code: 'VALIDATION_ERROR' }, meta: { correlation_id: 'c-400' } },
  401: { meta: { correlation_id: 'c-401' } },
  403: { error: { code: 'FORBIDDEN' }, meta: { correlation_id: 'c-403' } },
  409: { error: { code: 'CONFLICT' }, meta: { correlation_id: 'c-409' } },
  503: {},
};
type Outcome = keyof typeof BODY | 'network';
const OUTCOMES: Outcome[] = [201, 400, 401, 403, 409, 503, 'network'];
const CHANGES = ['none', 'shop', 'token'] as const;
const TIMINGS = ['before-status', 'during-body'] as const;
const MOUNTED = ['sender', 'new', 'both', 'none'] as const;

const A: DraftOwner = { token: 'T', merchantId: 'shop-A' };
const NEXT: Record<(typeof CHANGES)[number], DraftOwner> = {
  none: A,
  shop: { token: 'T', merchantId: 'shop-B' },
  token: { token: 'T2', merchantId: 'shop-A' },
};

function store(owner: DraftOwner) {
  storage.set('shipde_session_ref', owner.token);
  storage.set('shipde_merchant', JSON.stringify({ id: owner.merchantId }));
}

function screen() {
  const seen = { written: [] as boolean[], detached: [] as CreateState[], logout: [] as string[] };
  const h: DraftHandlers = {
    onSessionInvalid: (id) => seen.logout.push(id),
    onWritten: (made) => seen.written.push(made),
    onDetached: (s) => seen.detached.push(s),
  };
  return { h, seen };
}
type Seen = ReturnType<typeof screen>['seen'];
const nothing = (seen: Seen, label: string) =>
  assert.deepEqual(seen, { written: [], detached: [], logout: [] }, label);

/** Runs one row: send under A, change the owner, then let the answer come; returns what was seen. */
async function run(
  outcome: Outcome,
  change: (typeof CHANGES)[number],
  timing: (typeof TIMINGS)[number],
  mounted: (typeof MOUNTED)[number]
) {
  let respond: (r: Response) => void = () => {};
  let fail: (e: Error) => void = () => {};
  let release: () => void = () => {};
  let statusSeen: () => void = () => {};
  const atStatus = new Promise<void>((done) => (statusSeen = done));
  globalThis.fetch = (() =>
    new Promise<Response>((ok, ko) => {
      respond = ok;
      fail = ko;
    })) as typeof fetch;
  const sender = screen();
  const offSender = registerDraftScreen(A, sender.h);
  const sending = submitDraft(A, command, FRESH, sender.h);
  const text = JSON.stringify(outcome === 'network' ? {} : BODY[outcome]);
  const answer = () => {
    if (outcome === 'network') return fail(new TypeError('Failed to fetch'));
    if (timing === 'before-status') return respond(new Response(text, { status: outcome }));
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        release = () => {
          controller.enqueue(new TextEncoder().encode(text));
          controller.close();
        };
        statusSeen();
      },
    });
    respond(new Response(body, { status: outcome }));
  };
  // Before the status line: the owner changes, then the answer arrives. During the body: the
  // status line arrives under A (a 403 locks then), the owner changes, then the body arrives.
  if (timing === 'during-body' && outcome !== 'network') {
    answer();
    await atStatus;
    await new Promise((done) => setTimeout(done, 10));
  }
  store(NEXT[change]);
  // The screen remounts for the new owner (or stays), as the AppShell does.
  if (mounted === 'new' || mounted === 'none') offSender();
  const next = screen();
  if (mounted === 'new' || mounted === 'both') registerDraftScreen(NEXT[change], next.h);
  if (timing === 'before-status' || outcome === 'network') answer();
  else release();
  await sending;
  return { sender: sender.seen, next: next.seen };
}

beforeEach(() => {
  resetDraftStore();
  storage.clear();
  store(A);
});

for (const change of ['shop', 'token'] as const)
  for (const outcome of OUTCOMES)
    for (const timing of TIMINGS)
      for (const mounted of MOUNTED)
        test(`owner change (${change}) · ${outcome} · ${timing} · mounted: ${mounted}`, async () => {
          const seen = await run(outcome, change, timing, mounted);
          // No other screen ever hears it, and the store keeps nothing for either owner.
          nothing(seen.next, 'the screen of the new owner');
          assert.equal(draftSnapshot(NEXT[change]), FRESH);
          assert.equal(draftSnapshot(A), FRESH);
          if (mounted === 'new' || mounted === 'none') {
            nothing(seen.sender, 'an unmounted sender');
            return;
          }
          // The mounted sender alone shows it: never a refresh, a created draft or a logout.
          assert.deepEqual(seen.sender.written, []);
          assert.deepEqual(seen.sender.logout, []);
          const shown = seen.sender.detached.at(-1);
          assert.ok(shown);
          assert.equal(shown.sending, false);
          assert.equal(shown.created, null);
          assert.equal(shown.command, command);
          assert.equal(shown.uncertain, true);
          // A network failure after the change is a replaced session too (round 9): no retry.
          assert.equal(shown.locked?.kind, 'replaced');
          assert.equal(shown.error?.kind, 'replaced');
        });

// The control rows: with no owner change the store keeps the outcome and the latest screen of the
// same owner (else the mounted sender) hears its side effects.
const SIDE: Record<Outcome, Partial<Seen>> = {
  201: { written: [true] },
  400: {},
  401: { logout: ['c-401'] },
  403: {},
  409: { written: [false] },
  503: { written: [false] },
  network: { written: [false] },
};
for (const outcome of OUTCOMES)
  for (const mounted of MOUNTED)
    test(`no owner change · ${outcome} · mounted: ${mounted}`, async () => {
      const seen = await run(outcome, 'none', 'before-status', mounted);
      const hears = mounted === 'sender' ? 'sender' : mounted === 'none' ? null : 'next';
      for (const who of ['sender', 'next'] as const) {
        const expected = who === hears ? SIDE[outcome] : {};
        assert.deepEqual(
          seen[who],
          { written: [], detached: [], logout: [], ...expected },
          `${who} (${hears ?? 'none'} hears)`
        );
      }
      const held = draftSnapshot(A);
      assert.equal(held.sending, false);
      if (outcome === 201) assert.equal(held.created?.correlationId, 'c-201');
      if (outcome === 403) assert.equal(held.locked?.kind, 'forbidden');
    });

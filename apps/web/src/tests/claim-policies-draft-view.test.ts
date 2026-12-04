import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { CreateDraftError } from '@/features/claim-policies/create-draft-api';
import { FRESH, type CreateState } from '@/features/claim-policies/create-draft-store';
import { createDraftCommand } from '@/features/claim-policies/draft-command';
import {
  TEXT,
  deriveDraftView,
  type DraftPermission,
  type DraftView,
} from '@/features/claim-policies/draft-view';

// FEAT-CLP-01 Slice B2, review round 6 state audit (D22): every store state × permission × sheet
// open/closed, with the expected actions and messages written out independently of the code.
const command = createDraftCommand({
  carrier_code: 'GHTK',
  claim_category: 'LOST',
  trigger_event: 'PICKED_UP',
  deadline_days: '30',
  evidence_requirements: ['PACKING_VIDEO'],
  source_reference: 'Hợp đồng GHTK 2026, điều 7',
  effective_from: '2026-12-01',
  effective_to: '',
});
assert.ok(command);
const owner = { token: 'token-a', merchantId: 'shop-1' };
const e503 = new CreateDraftError('unavailable', 'corr-503');
const e403 = new CreateDraftError('forbidden', 'corr-403');
const eReplaced = new CreateDraftError('replaced', 'corr-swap', [], true);
const e400 = new CreateDraftError('rejected', 'corr-400', ['source_reference']);
const policy = { version: 1 } as unknown as NonNullable<CreateState['created']>['policy'];

const STATES: Record<string, CreateState> = {
  idle: FRESH,
  sending: { ...FRESH, command, owner, sending: true },
  'held-unknown': { ...FRESH, command, owner, uncertain: true, error: e503 },
  'held-unknown+403': { ...FRESH, command, owner, uncertain: true, error: e403, locked: e403 },
  'locked-replaced': {
    ...FRESH,
    command,
    owner,
    uncertain: true,
    error: eReplaced,
    locked: eReplaced,
  },
  'locked-403': { ...FRESH, error: e403, locked: e403, owner },
  'settled-created': { ...FRESH, created: { policy, correlationId: 'corr-201' } },
  'settled-400': { ...FRESH, error: e400, owner },
};
const PERMISSIONS: DraftPermission[] = [
  'allowed',
  'checking',
  'denied',
  'list-403',
  'unknown',
  'replaced',
];

type Expected = Pick<
  DraftView,
  | 'entry'
  | 'sheetOpen'
  | 'editable'
  | 'saving'
  | 'canRetry'
  | 'canDiscard'
  | 'openAfterDiscard'
  | 'pending'
  | 'created'
  | 'frozenValues'
> & { lines: string[] };

/** Entry outside the sheet when nothing is held: only the grant offers "Tạo bản nháp". */
function freeEntry(p: DraftPermission, locked: boolean): DraftView['entry'] {
  if (p === 'checking' || p === 'denied' || p === 'list-403') return 'none';
  if (p === 'replaced') return 'replaced';
  if (locked) return 'locked';
  return p === 'allowed' ? 'create' : 'recheck';
}

const NONE = {
  saving: false,
  canRetry: false,
  canDiscard: false,
  openAfterDiscard: false,
  pending: null,
  created: false,
};

function expected(name: string, p: DraftPermission, open: boolean): Expected {
  const grant = p === 'allowed';
  switch (name) {
    case 'idle':
      return {
        ...NONE,
        entry: freeEntry(p, false),
        sheetOpen: open && (grant || p === 'replaced'),
        editable: grant,
        frozenValues: false,
        lines: p === 'replaced' ? [TEXT.replaced] : [],
      };
    case 'sending':
      // Any permission: the pending command stays reachable and locked while it is sent.
      return {
        ...NONE,
        entry: 'view-held',
        sheetOpen: open,
        editable: false,
        saving: true,
        frozenValues: true,
        lines: [],
      };
    case 'held-unknown':
      // Retry and discard stay whatever the permission says; only the grant reopens a new form.
      return {
        ...NONE,
        entry: 'view-held',
        sheetOpen: open,
        editable: false,
        canRetry: true,
        canDiscard: true,
        openAfterDiscard: open && grant,
        pending: open ? null : TEXT.pendingRetry,
        frozenValues: true,
        lines: [TEXT.unknownRetry],
      };
    case 'held-unknown+403':
      // The 403 never settles the earlier unknown outcome: both texts, no retry anywhere.
      return {
        ...NONE,
        entry: 'view-held',
        sheetOpen: open,
        editable: false,
        canDiscard: true,
        pending: open ? null : TEXT.pendingNoRetry,
        frozenValues: true,
        lines: [TEXT.unknownNoRetry, TEXT.forbidden],
      };
    case 'locked-replaced':
      return {
        ...NONE,
        entry: 'view-held',
        sheetOpen: open,
        editable: false,
        pending: open ? null : TEXT.replacedUncertain,
        frozenValues: true,
        lines: [TEXT.replacedUncertain],
      };
    case 'locked-403':
      return {
        ...NONE,
        entry: freeEntry(p, true),
        sheetOpen: open,
        editable: false,
        frozenValues: false,
        lines: p === 'replaced' ? [TEXT.replaced] : [TEXT.forbidden],
      };
    case 'settled-created':
      return {
        ...NONE,
        entry: freeEntry(p, false),
        sheetOpen: open && (grant || p === 'replaced'),
        editable: grant,
        created: !(open && (grant || p === 'replaced')),
        frozenValues: false,
        lines: p === 'replaced' ? [TEXT.replaced] : [],
      };
    case 'settled-400':
      return {
        ...NONE,
        entry: freeEntry(p, false),
        sheetOpen: open,
        editable: grant,
        frozenValues: false,
        lines: p === 'replaced' ? [TEXT.replaced] : [TEXT.rejected],
      };
    default:
      throw new Error(name);
  }
}

function actual(view: DraftView): Expected {
  const { outcome, ...rest } = view;
  const picked: Expected = {
    entry: rest.entry,
    sheetOpen: rest.sheetOpen,
    editable: rest.editable,
    saving: rest.saving,
    canRetry: rest.canRetry,
    canDiscard: rest.canDiscard,
    openAfterDiscard: rest.openAfterDiscard,
    pending: rest.pending,
    created: rest.created,
    frozenValues: rest.frozenValues,
    lines: outcome?.lines ?? [],
  };
  return picked;
}

for (const [name, state] of Object.entries(STATES))
  for (const permission of PERMISSIONS)
    for (const open of [true, false])
      test(`${name} × ${permission} × sheet ${open ? 'open' : 'closed'}`, () => {
        const view = deriveDraftView({ state, permission, ownerMatch: true, open });
        assert.deepEqual(actual(view), expected(name, permission, open));
        // No text offers a retry while retry is disabled (round 6, finding 3).
        const texts = [...(view.outcome?.lines ?? []), view.pending ?? ''].join(' ');
        if (!view.canRetry) assert.doesNotMatch(texts, /[Tt]hử lại/);
      });

// A held command whose token or shop is no longer the stored session is locked as replaced.
for (const name of ['sending', 'held-unknown', 'held-unknown+403'])
  for (const permission of PERMISSIONS)
    for (const open of [true, false])
      test(`${name} × ${permission} × sheet ${open ? 'open' : 'closed'} × owner changed`, () => {
        const view = deriveDraftView({ state: STATES[name], permission, ownerMatch: false, open });
        const uncertain = STATES[name].uncertain;
        assert.deepEqual(actual(view), {
          ...NONE,
          entry: 'view-held',
          sheetOpen: open,
          editable: false,
          pending: uncertain && !open ? TEXT.replacedUncertain : null,
          frozenValues: true,
          lines: [uncertain ? TEXT.replacedUncertain : TEXT.replaced],
        });
      });

test('round 6 repro: discard under a list 403 or denial closes the sheet, no new form', () => {
  for (const permission of ['list-403', 'denied', 'checking'] as const) {
    const held = deriveDraftView({
      state: STATES['held-unknown'],
      permission,
      ownerMatch: true,
      open: true,
    });
    assert.equal(held.canDiscard, true);
    assert.equal(held.openAfterDiscard, false);
    const after = deriveDraftView({ state: FRESH, permission, ownerMatch: true, open: true });
    assert.equal(after.sheetOpen, false);
    assert.equal(after.editable, false);
    assert.equal(after.entry, 'none');
  }
});

test('round 6 repro: a 403 on retry keeps the unknown-outcome warning, with no retry', () => {
  const open = deriveDraftView({
    state: STATES['held-unknown+403'],
    permission: 'allowed',
    ownerMatch: true,
    open: true,
  });
  assert.deepEqual(open.outcome, {
    lines: [TEXT.unknownNoRetry, TEXT.forbidden],
    correlationId: 'corr-403',
  });
  assert.equal(open.canRetry, false);
  const closed = deriveDraftView({
    ...{ state: STATES['held-unknown+403'] },
    permission: 'allowed',
    ownerMatch: true,
    open: false,
  });
  assert.equal(closed.pending, TEXT.pendingNoRetry);
});

import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { draftForm, type DraftClaim } from './drafts.forms';
import { DraftsService } from './drafts.service';

// FEAT-COM-08 review round 7 (D8): the create that makes a ticket discards the form's draft in
// its own transaction. No client cleanup runs after it, so nothing can match text afterwards.
type Row = {
  fields: unknown;
  version: number;
  expires_at: Date;
  discarded_until: Date | null;
  writer: string | null;
  discarded_by_create?: string | null;
};

const TAB_A = '0b9c2f4e-7a1d-4c3e-9f5a-2d6b8e1c4a7f';
const TAB_B = '5e3a1c7d-2b4f-4e6a-8c9d-1f2e3a4b5c6d';

function fixture() {
  let row: Row | null = null;
  const audits: Array<{ action: string; version: number }> = [];
  const tx = {
    formDraft: {
      findUnique: async () => (row ? { ...row } : null),
      upsert: async (args: { create: Partial<Row>; update: Partial<Row> }) => {
        row = {
          ...(row ?? { discarded_until: null, writer: null }),
          ...(row ? args.update : args.create),
        } as Row;
        return { ...row, form_key: 'support_request', updated_at: new Date() };
      },
    },
    auditLog: {
      create: async ({ data }: { data: { action: string; new_value: { version: number } } }) =>
        audits.push({ action: data.action, version: data.new_value.version }),
    },
  };
  const db = { extended: { $transaction: (run: (t: typeof tx) => unknown) => run(tx) } };
  const rbac = {
    lockAndAuthorizeActor: async () => ({
      actorSnapshot: { role: 'OWNER' },
      permSet: new Set(['support:request_create']),
    }),
  };
  const service = new DraftsService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService,
    {}
  );
  const actor = { merchantId: 'm', userId: 'u', role: 'OWNER' } as unknown as ActorContext;
  const form = draftForm('support_request');
  return {
    save: (version: number | null, subject: string, writer: string | null) =>
      service.save(actor, form, { version, fields: { subject }, writer }, 'corr') as Promise<{
        version: number;
      }>,
    // The create's transaction, after the caller authorized the actor.
    submit: (claim: Omit<DraftClaim, 'createId'> & { createId?: string | null }) =>
      service.discardSubmitted(
        tx as unknown as Prisma.TransactionClient,
        actor,
        form,
        { createId: null, ...claim },
        'c'
      ),
    discard: (expected: number | null) => service.discard(actor, form, expected, 'corr'),
    row: () => row,
    audits,
  };
}

async function refused(call: Promise<unknown>) {
  const error = await call.then(
    () => assert.fail('expected a 409'),
    (e: { getStatus(): number; getResponse(): { error: Record<string, unknown> } }) => e
  );
  assert.equal(error.getStatus(), 409);
  return error.getResponse().error;
}

test('P0: a newer draft another tab saved with the same text is kept by the create', async () => {
  const f = fixture();
  await f.save(null, 'Không in được nhãn', TAB_A);
  // Tab B starts a new draft with the very same text on top of version 1.
  await f.save(1, 'Không in được nhãn', TAB_B);
  await f.submit({ version: 1, writer: TAB_A });
  assert.deepEqual([f.row()?.version, f.row()?.fields], [2, { subject: 'Không in được nhãn' }]);
  assert.ok((f.row()?.expires_at.getTime() ?? 0) > Date.now(), 'still live');
  assert.equal(f.row()?.writer, TAB_B);
  assert.deepEqual(
    f.audits.map((a) => a.action),
    ['FORM_DRAFT_STARTED'],
    'nothing discarded'
  );
});

test('P0: a draft started after the ticket (from its tombstone) is never erased by the create', async () => {
  const f = fixture();
  await f.save(null, 'X', TAB_A);
  await f.submit({ version: 1, writer: TAB_A });
  await refused(f.save(null, 'X', TAB_B));
  await f.save(2, 'X', TAB_B);
  // A second ticket from a form that knew no draft (or an old one) keeps tab B's draft.
  for (const version of [null, 1, 2]) await f.submit({ version, writer: null });
  assert.deepEqual([f.row()?.version, f.row()?.writer], [3, TAB_B]);
});

test('P1: a save of the form committed before the create (answer lost) is discarded', async () => {
  const f = fixture();
  await f.save(null, 'B base', TAB_A);
  // PUT "A" based on version 1 commits as version 2; its answer never reaches the form.
  await f.save(1, 'A', TAB_A);
  await f.submit({ version: 1, writer: TAB_A });
  assert.deepEqual([f.row()?.version, f.row()?.fields, f.row()?.expires_at.getTime()], [3, {}, 0]);
  assert.deepEqual(f.audits.at(-1), { action: 'FORM_DRAFT_DISCARDED', version: 2 });
});

test('P1: a save of the form landing after the create is refused, never a draft again', async () => {
  const f = fixture();
  await f.save(null, 'B base', TAB_A);
  await f.submit({ version: 1, writer: TAB_A });
  const late = await refused(f.save(1, 'A', TAB_A));
  assert.deepEqual([late.code, late.discarded_version], ['DRAFT_DISCARDED', 2]);
  assert.deepEqual(f.row()?.fields, {});
});

test('P1: with no draft known, the create still leaves a tombstone for the save in flight', async () => {
  const f = fixture();
  await f.submit({ version: null, writer: TAB_A });
  assert.deepEqual([f.row()?.version, f.row()?.expires_at.getTime()], [1, 0]);
  assert.ok((f.row()?.discarded_until?.getTime() ?? 0) > Date.now());
  const late = await refused(f.save(null, 'A', TAB_A));
  assert.equal(late.code, 'DRAFT_DISCARDED');
  assert.equal(f.audits.length, 0, 'nothing live was discarded');
});

test('a draft the form saw (restored from another session) is discarded at its version', async () => {
  const f = fixture();
  await f.save(null, 'Bản cũ', TAB_B);
  await f.submit({ version: 1, writer: TAB_A });
  assert.deepEqual([f.row()?.version, f.row()?.writer], [2, null]);
});

// Review round 9 (D8): the tombstone says which create wrote it, so the client never guesses.
const CREATE_A = '9d4c7a2e-3f1b-4a6c-8e5d-7b2a1c9f0e3d';

test('round 9: a tombstone the create wrote names that create in DRAFT_DISCARDED', async () => {
  const f = fixture();
  await f.save(null, 'A', TAB_A);
  await f.submit({ version: 1, writer: TAB_A, createId: CREATE_A });
  assert.equal(f.row()?.discarded_by_create, CREATE_A);
  const late = await refused(f.save(1, 'A', TAB_A));
  assert.deepEqual(
    [late.code, late.discarded_version, late.discarded_by_create],
    ['DRAFT_DISCARDED', 2, CREATE_A]
  );
});

test('round 9: a DELETE tombstone names no create, also after a create tombstone', async () => {
  const f = fixture();
  await f.save(null, 'A', TAB_A);
  await f.discard(1); // the user (or another tab) discarded it: no ticket holds this text
  const deleted = await refused(f.save(1, 'A', TAB_A));
  assert.deepEqual([deleted.discarded_version, deleted.discarded_by_create], [2, null]);
  // A create tombstone, then a new draft from it and its DELETE: the latest tombstone counts.
  await f.submit({ version: 2, writer: TAB_A, createId: CREATE_A });
  await f.save(3, 'B', TAB_B);
  assert.equal(f.row()?.discarded_by_create, null, 'a live draft carries no create id');
  await f.discard(4);
  const late = await refused(f.save(1, 'A', TAB_A));
  assert.deepEqual([late.discarded_version, late.discarded_by_create], [5, null]);
});

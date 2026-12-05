import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { draftForm } from './drafts.forms';
import { DraftsService } from './drafts.service';

// FEAT-COM-08 review round 4 (D4, D8): a save whose connection was lost can reach the server after
// the post-create DELETE. The discard keeps a tombstone for the draft lifetime that refuses it.
type Row = {
  form_key: string;
  fields: unknown;
  version: number;
  expires_at: Date;
  discarded_until: Date | null;
  created_at: Date;
  updated_at: Date;
};

function fixture() {
  let row: Row | null = null;
  const audits: Array<{ action: string; version: number }> = [];
  const tx = {
    formDraft: {
      findUnique: async () => (row ? { ...row } : null),
      upsert: async (args: { create: Partial<Row>; update: Partial<Row> }) => {
        const now = new Date();
        const base = row ?? ({ created_at: now, discarded_until: null } as Row);
        row = { ...base, ...(row ? args.update : args.create), updated_at: now } as Row;
        return { ...row };
      },
      update: async ({ data }: { data: Partial<Row> }) => {
        row = { ...(row as Row), ...data };
        return { ...row };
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
  const fields = { subject: 'Không in được nhãn GHN' };
  return {
    save: (version: number | null, text = fields) =>
      service.save(actor, form, { version, fields: text, writer: null }, 'corr') as Promise<{
        version: number;
      }>,
    discard: (expected: number | null = null) => service.discard(actor, form, expected, 'corr'),
    row: () => row,
    setRow: (patch: Partial<Row>) => {
      row = { ...(row as Row), ...patch };
    },
    audits,
  };
}

async function refused(call: Promise<unknown>, code: string) {
  const error = await call.then(
    () => assert.fail('expected a 409'),
    (e: { getStatus(): number; getResponse(): { error: Record<string, unknown> } }) => e
  );
  assert.equal(error.getStatus(), 409);
  assert.equal(error.getResponse().error.code, code);
  return error.getResponse().error;
}

test('a create that lands after a DELETE (no draft before) is refused, not recreated', async () => {
  const f = fixture();
  await f.discard();
  const error = await refused(f.save(null), 'DRAFT_DISCARDED');
  assert.equal(error.current_version, null);
  assert.equal(error.discarded_version, 1);
  assert.deepEqual(f.row()?.fields, {});
  assert.equal(f.row()?.expires_at.getTime(), 0);
});

test('a discarded draft refuses every earlier save; its tombstone version starts a new one', async () => {
  const f = fixture();
  await f.save(null);
  await f.save(1);
  await f.discard(2);
  for (const late of [null, 1, 2]) {
    const error = await refused(f.save(late), 'DRAFT_DISCARDED');
    assert.equal(error.discarded_version, 3);
  }
  const fresh = await f.save(3, { subject: 'Đơn mới' });
  assert.equal(fresh.version, 4);
  assert.equal(f.row()?.discarded_until, null, 'the new draft clears the tombstone');
  const stale = await refused(f.save(null), 'CONFLICT');
  assert.equal(stale.current_version, 4);
  assert.deepEqual(
    f.audits,
    [
      { action: 'FORM_DRAFT_STARTED', version: 1 },
      { action: 'FORM_DRAFT_DISCARDED', version: 2 },
      { action: 'FORM_DRAFT_STARTED', version: 4 },
    ],
    'only the live draft discard is audited'
  );
});

test('a DELETE based on the tombstone moves it, so a lost restart save is refused too', async () => {
  const f = fixture();
  await f.discard();
  await f.discard(1);
  const error = await refused(f.save(1), 'DRAFT_DISCARDED');
  assert.equal(error.discarded_version, 2);
  assert.equal(f.audits.length, 0, 'nothing live was discarded');
});

test('the tombstone lasts the draft lifetime, then a null save starts a draft as before', async () => {
  const f = fixture();
  await f.save(null);
  await f.discard(1);
  const until = f.row()?.discarded_until?.getTime() ?? 0;
  const lifetime = 7 * 24 * 60 * 60 * 1000;
  assert.ok(Math.abs(until - (Date.now() + lifetime)) < 5000, 'held for FORM_DRAFT_TTL_DAYS');
  f.setRow({ discarded_until: new Date(Date.now() - 1) });
  const restarted = await f.save(null, { subject: 'Sau 7 ngày' });
  assert.equal(restarted.version, 3);
});

// Review round 6 (D8): the DELETE names the version it discards. A retry of a discard whose 204
// was dropped (the same user signed in again in another tab) must never erase a newer draft.
test('P0: a DELETE for an older version leaves the newer draft and answers its version', async () => {
  const f = fixture();
  await f.save(null);
  await f.discard(1);
  await refused(f.save(null), 'DRAFT_DISCARDED');
  await f.save(2, { subject: 'Tab B' });
  for (const stale of [1, null, 2, 4]) {
    const error = await refused(f.discard(stale), 'CONFLICT');
    assert.equal(error.current_version, 3);
  }
  assert.deepEqual([f.row()?.version, f.row()?.fields], [3, { subject: 'Tab B' }]);
  assert.ok((f.row()?.expires_at.getTime() ?? 0) > Date.now(), 'still live');
  await f.discard(3);
  assert.deepEqual([f.row()?.version, f.row()?.fields], [4, {}]);
});

test('P0: repeating a discard that succeeded writes nothing, and audits once', async () => {
  const f = fixture();
  await f.save(null);
  await f.discard(1);
  const first = { ...f.row() };
  await f.discard(1);
  await f.discard(null);
  assert.deepEqual(f.row(), first, 'the held tombstone is not touched');
  assert.deepEqual(
    f.audits.map((a) => a.action),
    ['FORM_DRAFT_STARTED', 'FORM_DRAFT_DISCARDED']
  );
});

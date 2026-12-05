import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';

const actor = { merchantId: randomUUID(), userId: randomUUID(), sessionId: randomUUID() };
const cid = randomUUID();
const DAY = 24 * 60 * 60 * 1000;
const resolvedAt = new Date('2026-12-01T00:00:00Z');
const reason = 'Lỗi vẫn còn, STK 0123456789';

type Reply = { id: string; idempotency_key: string; request_hash: string; message: string };

async function fixture(
  status = 'RESOLVED',
  perms = ['support:request_transition'],
  role = 'OWNER'
) {
  const { SupportStatusService } = await import('./support.status.service');
  const ticket = {
    id: randomUUID(),
    merchant_id: actor.merchantId,
    status,
    version: 3,
    resolved_at: status === 'RESOLVED' ? resolvedAt : (null as Date | null),
  };
  const replies: Reply[] = [];
  const audits: Record<string, unknown>[] = [];
  const db = {
    $queryRaw: async (_sql: TemplateStringsArray, id: string, merchant: string) =>
      id === ticket.id && merchant === ticket.merchant_id ? [{ ...ticket }] : [],
    deviceSession: { findFirst: async () => ({ id: actor.sessionId }) },
    supportReply: {
      findUnique: async ({ where }: { where: { request_id_author_id_idempotency_key: Reply } }) =>
        replies.find(
          (r) => r.idempotency_key === where.request_id_author_id_idempotency_key.idempotency_key
        ) ?? null,
      create: async ({ data }: { data: Omit<Reply, 'id'> }) => {
        const row = { id: randomUUID(), ...data };
        replies.push(row);
        return row;
      },
    },
    supportRequest: {
      update: async ({ data }: { data: { status: string; resolved_at: null } }) => {
        Object.assign(ticket, { status: data.status, resolved_at: data.resolved_at });
        ticket.version += 1;
      },
    },
    auditLog: { create: async ({ data }: { data: Record<string, unknown> }) => audits.push(data) },
  };
  const prisma = {
    auditLog: db.auditLog,
    $transaction: async (work: (tx: typeof db) => Promise<unknown>) => {
      const snapshot = { replies: replies.length, audits: audits.length, ...ticket };
      try {
        return await work(db);
      } catch (err) {
        replies.length = snapshot.replies;
        audits.length = snapshot.audits;
        Object.assign(ticket, snapshot);
        throw err;
      }
    },
  };
  const rbac = {
    lockAndAuthorizeActor: async () => ({
      actorSnapshot: { ...actor, role },
      permSet: new Set(perms),
    }),
  };
  const service = new SupportStatusService(
    prisma as unknown as PrismaService,
    rbac as unknown as RbacService
  );
  service.now = () => new Date(resolvedAt.getTime() + 13 * DAY);
  return { service, ticket, replies, audits };
}

test('ST-SUP-01: a shop reopens a RESOLVED ticket; the reason joins the thread, not the audit', async () => {
  const f = await fixture();
  const out = await f.service.change(
    actor,
    f.ticket.id,
    { status: 'OPEN', version: 3, reason },
    cid
  );
  assert.deepEqual(
    [out.data.status, out.data.version, out.data.resolved_at, out.data.reply_id],
    ['OPEN', 4, null, f.replies[0].id]
  );
  assert.deepEqual([f.ticket.status, f.ticket.version, f.ticket.resolved_at], ['OPEN', 4, null]);
  assert.equal(f.replies[0].message, reason);
  assert.equal(f.audits.length, 1);
  assert.equal(f.audits[0].action, 'SUPPORT_STATUS_TRANSITION');
  assert.ok(!JSON.stringify(f.audits).includes('0123456789'));
});

test('AC-SUP-04: a skip to RESOLVED is 400 and a stale version is 409; nothing is written', async () => {
  const open = await fixture('OPEN');
  await assert.rejects(
    open.service.change(actor, open.ticket.id, { status: 'RESOLVED', version: 3, reason }, cid),
    { code: 'INVALID_STATUS_TRANSITION' }
  );
  const stale = await fixture();
  await assert.rejects(
    stale.service.change(actor, stale.ticket.id, { status: 'OPEN', version: 2, reason }, cid),
    { code: 'CONCURRENT_MODIFICATION' }
  );
  for (const f of [open, stale])
    assert.deepEqual([f.replies.length, f.audits.length, f.ticket.version], [0, 0, 3]);
});

test('G03: the reopen window closes exactly 14 days after resolution and fails closed', async () => {
  const late = await fixture();
  late.service.now = () => new Date(resolvedAt.getTime() + 14 * DAY);
  await assert.rejects(
    late.service.change(actor, late.ticket.id, { status: 'OPEN', version: 3, reason }, cid),
    { code: 'SUPPORT_REOPEN_WINDOW_EXPIRED' }
  );
  const unknown = await fixture();
  unknown.ticket.resolved_at = null;
  await assert.rejects(
    unknown.service.change(actor, unknown.ticket.id, { status: 'OPEN', version: 3, reason }, cid),
    { code: 'SUPPORT_REOPEN_WINDOW_EXPIRED' }
  );
  assert.equal(late.ticket.status, 'RESOLVED');
});

test('D-A3-5: a resent reopen replays its outcome; another reason for that version conflicts', async () => {
  const f = await fixture();
  const first = await f.service.change(
    actor,
    f.ticket.id,
    { status: 'OPEN', version: 3, reason },
    cid
  );
  const again = await f.service.change(
    actor,
    f.ticket.id,
    { status: 'OPEN', version: 3, reason },
    cid
  );
  assert.deepEqual(again, first);
  assert.deepEqual([f.replies.length, f.audits.length, f.ticket.version], [1, 1, 4]);
  await assert.rejects(
    f.service.change(actor, f.ticket.id, { status: 'OPEN', version: 3, reason: 'Khác' }, cid),
    { code: 'IDEMPOTENCY_CONFLICT' }
  );
  // The internal key has a space, so a client Idempotency-Key can never take it.
  const { reopenKey } = await import('./support.status.dto');
  assert.match(reopenKey(3), / /);
});

test('AC-SUP-05: a foreign ticket is a 404 whose denial audit outlives the rollback', async () => {
  const f = await fixture();
  await assert.rejects(
    f.service.change(actor, randomUUID(), { status: 'OPEN', version: 3, reason }, cid),
    { code: 'RESOURCE_NOT_FOUND' }
  );
  assert.deepEqual(
    f.audits.map((a) => a.action),
    ['SUPPORT_STATUS_DENIED']
  );
});

test('AC-SUP-06: no transition capability or a platform admin is refused before the body is read', async () => {
  for (const f of [
    await fixture('RESOLVED', []),
    await fixture('RESOLVED', undefined, 'PLATFORM_ADMIN'),
  ]) {
    await assert.rejects(f.service.change(actor, f.ticket.id, null, cid), {
      code: 'FORBIDDEN_PERMISSION_REQUIRED',
    });
    assert.equal(f.ticket.status, 'RESOLVED');
  }
});

test('D-A3-6: the status body is strict', async () => {
  const { statusInput } = await import('./support.status.dto');
  for (const bad of [
    null,
    [],
    { status: 'OPEN', version: 3 },
    { status: 'OPEN', version: 3, reason: '   ' },
    { status: 'OPEN', version: '3', reason },
    { status: 'OPEN', version: 0, reason },
    { status: 'CLOSED', version: 3, reason },
    { status: 'OPEN', version: 3, reason, extra: 1 },
  ])
    assert.throws(() => statusInput(bad), { code: 'VALIDATION_ERROR' });
  assert.equal(statusInput({ status: 'OPEN', version: 3, reason }).reason, reason);
});

test('D-A3-7: non-owner shop roles receive support:request_transition', async () => {
  const { SYSTEM_ROLES } = await import('../rbac/rbac.constants');
  for (const role of SYSTEM_ROLES)
    assert.ok(role.permissions.includes('support:request_transition'), role.code);
});

import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';

const actor = { merchantId: randomUUID(), userId: randomUUID(), sessionId: randomUUID() };
const key = `reply-${randomUUID()}`;
const cid = randomUUID();

type Reply = { id: string; request_id: string; message: string; request_hash: string };

async function fixture(status: string, perms = ['support:request_reply'], role = 'OWNER') {
  const { SupportReplyService } = await import('./support.reply.service');
  const ticket = { id: randomUUID(), merchant_id: actor.merchantId, status, version: 3 };
  const replies: Reply[] = [];
  const audits: Record<string, unknown>[] = [];
  let failNextCreate = false;
  const db = {
    $queryRaw: async (_sql: TemplateStringsArray, id: string, merchant: string) =>
      id === ticket.id && merchant === ticket.merchant_id ? [{ ...ticket }] : [],
    deviceSession: { findFirst: async () => ({ id: actor.sessionId }) },
    supportReply: {
      findUnique: async () => replies.find((r) => r.request_id === ticket.id) ?? null,
      findUniqueOrThrow: async () => replies[0],
      create: async ({ data }: { data: Omit<Reply, 'id'> }) => {
        if (failNextCreate) {
          failNextCreate = false;
          // A concurrent same-key request committed first: the unique index rejects this one.
          replies.push({ id: randomUUID(), ...data });
          throw Object.assign(new Error('unique'), { code: 'P2002' });
        }
        const row = { id: randomUUID(), ...data };
        replies.push(row);
        return row;
      },
    },
    supportRequest: {
      update: async ({ data }: { data: { status: string } }) => {
        ticket.status = data.status;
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
        if ((err as { code?: string }).code !== 'P2002') replies.length = snapshot.replies;
        audits.length = snapshot.audits;
        Object.assign(ticket, { status: snapshot.status, version: snapshot.version });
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
  const service = new SupportReplyService(
    prisma as unknown as PrismaService,
    rbac as unknown as RbacService
  );
  return { service, ticket, replies, audits, raceNext: () => (failNextCreate = true) };
}

test('ST-SUP-01: a shop reply hands WAITING_FOR_SHOP back and audits no message text', async () => {
  const f = await fixture('WAITING_FOR_SHOP');
  const message = 'Số TK 0123456789, giao lại giúp tôi';
  const out = await f.service.add(actor, f.ticket.id, { message }, key, cid);
  assert.equal(out.data.message, message);
  assert.deepEqual([f.ticket.status, f.ticket.version], ['IN_PROGRESS', 4]);
  assert.equal(f.audits.length, 1);
  assert.equal(f.audits[0].action, 'SUPPORT_REPLY_ADD');
  assert.ok(!JSON.stringify(f.audits).includes('0123456789'));
});

test('ST-SUP-01: a RESOLVED ticket refuses replies and writes nothing', async () => {
  const f = await fixture('RESOLVED');
  await assert.rejects(f.service.add(actor, f.ticket.id, { message: 'Còn lỗi' }, key, cid), {
    code: 'SUPPORT_REQUEST_RESOLVED',
  });
  assert.deepEqual([f.replies.length, f.audits.length, f.ticket.version], [0, 0, 3]);
});

test('AC-SUP-03: a key replays its reply, conflicts on a new message, and survives a race', async () => {
  const f = await fixture('OPEN');
  const first = await f.service.add(actor, f.ticket.id, { message: 'Xin chào' }, key, cid);
  const again = await f.service.add(actor, f.ticket.id, { message: 'Xin chào' }, key, cid);
  assert.equal(again.data.id, first.data.id);
  assert.deepEqual([f.replies.length, f.ticket.version], [1, 4]);
  await assert.rejects(f.service.add(actor, f.ticket.id, { message: 'Khác' }, key, cid), {
    code: 'IDEMPOTENCY_CONFLICT',
  });

  const r = await fixture('OPEN');
  r.raceNext();
  const raced = await r.service.add(actor, r.ticket.id, { message: 'Đua' }, key, cid);
  assert.equal(raced.data.id, r.replies[0].id);
  assert.equal(r.replies.length, 1);
});

test('AC-SUP-05: a foreign ticket is a 404 whose denial audit outlives the rollback', async () => {
  const f = await fixture('OPEN');
  await assert.rejects(f.service.add(actor, randomUUID(), { message: 'Xin chào' }, key, cid), {
    code: 'RESOURCE_NOT_FOUND',
  });
  assert.equal(f.replies.length, 0);
  assert.deepEqual(
    f.audits.map((a) => a.action),
    ['SUPPORT_REPLY_DENIED']
  );
});

test('AC-SUP-06: no reply capability or a platform admin is refused before any input is read', async () => {
  for (const f of [await fixture('OPEN', []), await fixture('OPEN', undefined, 'PLATFORM_ADMIN')]) {
    await assert.rejects(f.service.add(actor, f.ticket.id, null, undefined, cid), {
      code: 'FORBIDDEN_PERMISSION_REQUIRED',
    });
    assert.equal(f.replies.length, 0);
  }
});

test('AC-SUP-02: reply input and thread paging are strict', async () => {
  const { replyInput, replyKey, replyPage } = await import('./support.reply.dto');
  for (const bad of [
    { message: '   ' },
    { message: 'x'.repeat(5001) },
    { message: 'ok', attachment_ids: [] },
    { message: 1 },
    [],
  ])
    assert.throws(() => replyInput(bad), { code: 'VALIDATION_ERROR' });
  // Code points, not UTF-16 units: 5000 astral characters are within the limit.
  assert.equal([...replyInput({ message: '😀'.repeat(5000) }).message].length, 5000);
  assert.throws(() => replyKey('short'), { code: 'VALIDATION_ERROR' });
  assert.throws(() => replyPage({ page: '1' }), { code: 'VALIDATION_ERROR' });
  assert.throws(() => replyPage({ limit: '101' }), { code: 'VALIDATION_ERROR' });
  assert.deepEqual(replyPage({}), { limit: 50, offset: 0 });
});

test('thread filter: unknown errors become 503 and SESSION_INVALID always says LOGIN', async () => {
  const { SupportThreadFilter } = await import('./support-thread.filter');
  const { CanonicalApiException } = await import('../auth/auth.service');
  const sent: { status: number; headers: Record<string, string>; body: string }[] = [];
  const host = () => {
    const out = { status: 0, headers: {} as Record<string, string>, body: '' };
    sent.push(out);
    const res = {
      status: (s: number) => ((out.status = s), res),
      setHeader: (k: string, v: string) => ((out.headers[k] = v), res),
      end: (b: string) => (out.body = b),
    };
    const http = { getRequest: () => ({ correlationId: cid }), getResponse: () => res };
    return { switchToHttp: () => http } as unknown as ArgumentsHost;
  };
  const filter = new SupportThreadFilter();
  const original = console.error;
  console.error = () => undefined;
  try {
    filter.catch(new Error('db password=secret'), host());
    filter.catch(new CanonicalApiException(401, 'SESSION_INVALID', 'Hết phiên'), host());
  } finally {
    console.error = original;
  }
  assert.equal(sent[0].status, 503);
  assert.ok(!sent[0].body.includes('secret'));
  assert.equal(JSON.parse(sent[1].body).error.next_action, 'LOGIN');
  assert.equal(JSON.parse(sent[1].body).meta.correlation_id, cid);
  assert.equal(sent[1].headers['Cache-Control'], 'private, no-store');
});

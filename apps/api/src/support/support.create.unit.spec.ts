import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import type { DraftsService } from '../drafts/drafts.service';

const actor = {
  merchantId: randomUUID(),
  userId: randomUUID(),
  sessionId: randomUUID(),
  role: 'OWNER',
};
const key = randomUUID();
const correlation = randomUUID();
const body = { subject: 'Order question', description: 'Please check the delivery date.' };

async function fixture() {
  const { SupportCreateService } = await import('./support.create.service');
  const tickets: { id: string }[] = [];
  const replays = new Map<string, { request_hash: string; request_id: string; expires_at: Date }>();
  const audits: Record<string, unknown>[] = [];
  const order = { id: randomUUID(), merchant_id: actor.merchantId };
  const db = {
    $queryRaw: async () => [{ id: actor.merchantId }],
    order: {
      findFirst: async ({ where }: { where: typeof order }) =>
        where.id === order.id && where.merchant_id === order.merchant_id ? order : null,
    },
    supportRequest: {
      create: async () => {
        const ticket = { id: randomUUID() };
        tickets.push(ticket);
        return ticket;
      },
    },
    supportCreateReplay: {
      findUnique: async () => replays.get(key),
      upsert: async ({ create }: { create: NonNullable<ReturnType<typeof replays.get>> }) =>
        replays.set(key, create),
    },
    auditLog: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        audits.push(data);
      },
    },
  };
  const prisma = {
    extended: {
      $transaction: async (work: (tx: typeof db) => Promise<unknown>) => {
        const count = tickets.length;
        try {
          return await work(db);
        } catch (err) {
          tickets.length = count;
          throw err;
        }
      },
    },
  };
  const rbac = {
    lockAndAuthorizeActor: async () => ({
      actorSnapshot: actor,
      permSet: new Set(['support:request_create']),
    }),
  };
  // FEAT-COM-08 D8: the draft discard the create runs inside its own transaction.
  const discards: Array<{ tx: unknown; claim: unknown }> = [];
  const drafts = {
    discardSubmitted: async (tx: unknown, _actor: unknown, _form: unknown, claim: unknown) => {
      discards.push({ tx, claim });
    },
  };
  const service = new SupportCreateService(
    prisma as unknown as PrismaService,
    rbac as unknown as RbacService,
    drafts as unknown as DraftsService
  );
  return { service, tickets, replays, order, db, audits, discards };
}

test('AC-SUP-02: invalid text and a foreign order are rejected before ticket creation', async () => {
  const f = await fixture();
  for (const bad of [
    { ...body, subject: 'tiny' },
    { ...body, description: 'short' },
  ]) {
    await assert.rejects(f.service.create(actor, bad, key, correlation), {
      code: 'VALIDATION_ERROR',
    });
  }
  f.order.merchant_id = randomUUID();
  await assert.rejects(
    f.service.create(
      actor,
      { ...body, context_type: 'ORDER', context_id: f.order.id },
      key,
      correlation
    ),
    { code: 'INVALID_CONTEXT_ENTITY' }
  );
  assert.equal(f.tickets.length, 0);
  assert.equal(f.audits.length, 0);
});

test('AC-SUP-03: replay returns the original receipt, conflicts on a changed body and expires after 24 hours', async () => {
  const f = await fixture();
  const create = (payload: typeof body) => f.service.create(actor, payload, key, correlation);
  const first = await create(body);
  assert.deepEqual(await create({ description: body.description, subject: body.subject }), first);
  await assert.rejects(create({ ...body, subject: 'Another question' }), {
    code: 'IDEMPOTENCY_CONFLICT',
    status: 409,
  });
  assert.equal(f.tickets.length, 1);
  assert.equal(f.audits.length, 1);
  const cached = f.replays.get(key)!;
  assert.ok(Math.abs(cached.expires_at.getTime() - Date.now() - 86_400_000) < 2000);
  cached.expires_at = new Date(0);
  assert.notDeepEqual(await create(body), first);
});

test('AC-SUP-10: ticket creation audits identifiers only and aborts if the audit write fails', async () => {
  const f = await fixture();
  const sensitive = {
    subject: 'Customer contact details',
    description: 'Contact person@example.invalid about account 1234567890',
  };
  await f.service.create(actor, sensitive, key, correlation);
  const [audit] = f.audits;
  assert.equal(audit.action, 'SUPPORT_REQUEST_CREATE');
  assert.equal(audit.user_id, actor.userId);
  assert.equal(audit.merchant_id, actor.merchantId);
  assert.equal(audit.entity_id, f.tickets[0].id);
  assert.ok(JSON.stringify(audit).includes(correlation));
  assert.doesNotMatch(
    JSON.stringify(audit),
    /example\.invalid|1234567890|Customer contact details/
  );
  f.replays.clear();
  f.db.auditLog.create = async () => {
    throw new Error('audit unavailable');
  };
  await assert.rejects(f.service.create(actor, sensitive, key, correlation), /audit unavailable/);
  assert.equal(f.tickets.length, 1);
  assert.equal(f.replays.size, 0);
});

test('AC-COM-08-10: only the create that makes the ticket discards its draft, in its transaction', async () => {
  const f = await fixture();
  const writer = randomUUID();
  const claimed = { ...body, draft_version: 2, draft_writer: writer };
  await f.service.create(actor, claimed, key, correlation);
  assert.deepEqual(f.discards, [{ tx: f.db, claim: { version: 2, writer, createId: null } }]);
  // A replay of the same key answers the first receipt and discards nothing again.
  await f.service.create(actor, claimed, key, correlation);
  assert.equal(f.discards.length, 1);
  // A body naming no draft touches none; a null version still names the form's own saves.
  f.replays.clear();
  await f.service.create(actor, body, key, correlation);
  assert.equal(f.discards.length, 1);
  f.replays.clear();
  await f.service.create(
    actor,
    { ...body, draft_version: null, draft_writer: writer },
    key,
    correlation
  );
  assert.deepEqual(f.discards.at(-1)?.claim, { version: null, writer, createId: null });
  // Round 9 (D8): the create id is recorded on the tombstone this create writes.
  const createId = randomUUID();
  f.replays.clear();
  await f.service.create(actor, { ...claimed, draft_create_id: createId }, key, correlation);
  assert.deepEqual(f.discards.at(-1)?.claim, { version: 2, writer, createId });
  const bads = [
    { draft_version: 0 },
    { draft_version: '1' },
    { draft_writer: 'tab-a' },
    { draft_create_id: 'create-1' },
  ];
  for (const bad of bads) {
    f.replays.clear();
    await assert.rejects(f.service.create(actor, { ...body, ...bad }, key, correlation), {
      code: 'VALIDATION_ERROR',
    });
  }
  assert.equal(f.discards.length, 3);
  // A failed audit rolls the whole create back, the discard with it (one transaction).
  f.db.auditLog.create = async () => {
    throw new Error('audit unavailable');
  };
  f.replays.clear();
  await assert.rejects(f.service.create(actor, claimed, key, correlation), /audit unavailable/);
  assert.equal(f.discards.length, 3, 'the discard runs after the ticket and its audit');
});

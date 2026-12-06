import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { Prisma } from '@prisma/client';
import { QUEUE_SMOKE_EVENT_TYPE } from '@shipde/contracts';
import {
  createLocalTestDatabase,
  createValidTestConfig,
  isLocalTestDb,
  skipLocalDbTest,
} from '@shipde/testkit';
import { PrismaService } from '../prisma/prisma.service';
import { OutboxDispatcher } from './outbox.dispatcher';

test('smoke claims skip a locked head, commit before enqueue and drain in due order', async () => {
  const local = isLocalTestDb() ? await createLocalTestDatabase(PrismaService) : undefined;
  let locker: PrismaService | undefined;
  let db: PrismaService;
  if (local) {
    db = local.prisma;
  } else {
    assert.ok(
      URL.canParse(process.env.DATABASE_URL ?? ''),
      'Set DATABASE_URL to a scratch PostgreSQL database'
    );
    const url = new URL(process.env.DATABASE_URL!);
    assert.ok(
      process.env.NODE_ENV !== 'production' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
        !url.searchParams.has('host'),
      'Use a loopback scratch PostgreSQL database'
    );
    url.searchParams.set('connection_limit', '1');
    const options = { datasourceUrl: url.toString() };
    db = new PrismaService(options);
    locker = new PrismaService(options);
  }

  const scope = randomUUID();
  const head = randomUUID();
  const [second, third] = [randomUUID(), randomUUID()].sort();
  const otherScope = randomUUID();
  const otherType = randomUUID();
  const future = randomUUID();
  const rows = [
    { id: head, scheduled_at: new Date(0) },
    { id: otherScope, correlation_id: randomUUID(), scheduled_at: new Date(1) },
    { id: otherType, event_type: 'fixture-other-event', scheduled_at: new Date(1) },
    { id: third, scheduled_at: new Date(2) },
    { id: second, scheduled_at: new Date(2) },
    { id: future, scheduled_at: new Date('2100-01-01T00:00:00Z') },
  ];
  try {
    await db.outboxEvent.createMany({
      data: rows.map((row) => ({
        event_type: QUEUE_SMOKE_EVENT_TYPE,
        correlation_id: scope,
        payload: {},
        ...row,
      })),
    });
    const dispatcher = new OutboxDispatcher(createValidTestConfig(), db);
    const enqueued: string[] = [];
    let observer: Prisma.TransactionClient | undefined;
    Object.assign(dispatcher, {
      queue: {
        async add(_name: string, { outboxId }: { outboxId: string }) {
          if (observer) {
            const [row] = await observer.$queryRaw<{ status: string }[]>`
              SELECT status::text FROM outbox_events WHERE id = ${outboxId}::uuid FOR UPDATE NOWAIT`;
            assert.equal(row.status, 'PROCESSING');
          }
          enqueued.push(outboxId);
        },
      },
    });
    if (!skipLocalDbTest('smoke dispatcher skips a row locked by another connection') && locker) {
      // Bound the old findMany + updateMany path, which waits on head instead of dispatching second.
      await db.$executeRaw`SET lock_timeout = '2s'`;
      await locker.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM outbox_events WHERE id = ${head}::uuid FOR UPDATE`;
        observer = tx;
        assert.deepEqual(await dispatcher.dispatchPending(1, scope), { dispatched: 1, failed: 0 });
        assert.deepEqual(enqueued, [second]);
        assert.equal(
          (await tx.outboxEvent.findUniqueOrThrow({ where: { id: head } })).status,
          'PENDING'
        );
      });
      observer = undefined;
    }

    const expected = locker ? [head, third] : [head, second, third];
    const previousCount = enqueued.length;
    assert.deepEqual(await dispatcher.dispatchPending(10, scope), {
      dispatched: expected.length,
      failed: 0,
    });
    assert.deepEqual(enqueued.slice(previousCount), expected);
    assert.deepEqual(await dispatcher.dispatchPending(1, scope), { dispatched: 0, failed: 0 });
    assert.equal(
      await db.outboxEvent.count({
        where: { id: { in: [otherScope, otherType, future] }, status: 'PENDING', attempts: 0 },
      }),
      3
    );
  } finally {
    try {
      await db.outboxEvent.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
    } finally {
      await Promise.all([locker?.$disconnect(), local ? local.close() : db.$disconnect()]);
    }
  }
});

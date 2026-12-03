import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpException } from '@nestjs/common';
import { QUEUE_SMOKE_EVENT_TYPE } from '@shipde/contracts';
import type { PrismaService } from '../prisma/prisma.service';
import { commandText, rewriteCommandPath } from './outbox-command-body';
import { eventId, expectedAttempts } from './outbox-command';
import { OutboxCommandService } from './outbox-command.service';

const ID = '7d0f5c1e-2b4a-4c8e-9f3d-1a2b3c4d5e6f';
const ACTOR = { userId: '11111111-2222-4333-8444-555555555555', sessionId: ID };

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof HttpException);
    return `${e.getStatus()} ${(e.getResponse() as { error: { code: string } }).error.code}`;
  }
  return 'no error';
}

test('AC-ADM-02-10 the command body is exactly one integer expected_attempts', () => {
  assert.equal(expectedAttempts('{"expected_attempts":3}'), 3);
  assert.equal(expectedAttempts(' {\n "expected_attempts" : 0 }\n'), 0);
  assert.equal(expectedAttempts('{"expected_attempts":999999999}'), 999999999);
  for (const bad of [
    null,
    undefined,
    '',
    '{}',
    '{"expected_attempts":3.0}',
    '{"expected_attempts":3e0}',
    '{"expected_attempts":-1}',
    '{"expected_attempts":03}',
    '{"expected_attempts":1000000000}',
    '{"expected_attempts":"3"}',
    '{"expected_attempts":2,"expected_attempts":3}',
    '{"expected_attempts":3,"x":1}',
    '[{"expected_attempts":3}]',
  ])
    assert.equal(
      code(() => expectedAttempts(bad)),
      '400 VALIDATION_ERROR',
      String(bad)
    );
});

test('AC-ADM-02-09 ids, undecodable paths and media types fail closed', () => {
  assert.equal(eventId(ID.toUpperCase()), ID);
  for (const bad of ['not-a-uuid', 'invalid', ['x'], undefined])
    assert.equal(
      code(() => eventId(bad)),
      '404 RESOURCE_NOT_FOUND'
    );
  assert.equal(
    rewriteCommandPath('/api/v1/admin/jobs/outbox-events/%FF/requeue?x=1'),
    '/api/v1/admin/jobs/outbox-events/invalid/requeue?x=1'
  );
  assert.equal(
    rewriteCommandPath('http://h/API/v1/admin/jobs/outbox-events/%E0%A4/discard/'),
    'http://h/API/v1/admin/jobs/outbox-events/invalid/discard/'
  );
  const fine = `/api/v1/admin/jobs/outbox-events/${ID}/requeue`;
  assert.equal(rewriteCommandPath(fine), fine);
  assert.equal(
    rewriteCommandPath('/api/v1/shipments/%FF/tracking'),
    '/api/v1/shipments/%FF/tracking'
  );
  const body = Buffer.from('{"expected_attempts":3}');
  assert.equal(commandText('application/json; charset=UTF-8', body), '{"expected_attempts":3}');
  assert.equal(commandText('text/plain', body), null);
  assert.equal(commandText(undefined, body), null);
  assert.equal(commandText('application/json', Buffer.from([0x7b, 0xff, 0x7d])), null);
});

type Row = {
  status: string;
  attempts: number;
  prior_attempts: number;
  event_type: string;
} | null;

/** A transaction double: the conditional update matches only when every condition holds. */
function service(row: Row) {
  const audits: unknown[] = [];
  const tx = {
    $queryRaw: async () => [],
    deviceSession: { findFirst: async () => ({ id: ID }) },
    user: {
      findUnique: async () => ({ role: 'PLATFORM_ADMIN', status: 'active', merchant_id: null }),
    },
    outboxEvent: {
      updateMany: async ({ where, data }: { where: any; data: any }) => {
        const match =
          row !== null &&
          Object.entries(where).every(([k, v]) =>
            k === 'id'
              ? v === ID
              : k === 'event_type'
                ? (v as { in: string[] }).in.includes(row.event_type)
                : (row as Record<string, unknown>)[k] === v
          );
        if (match) Object.assign(row, data);
        return { count: match ? 1 : 0 };
      },
      findUnique: async () => row && { ...row },
      findUniqueOrThrow: async () => ({ id: ID, ...row, scheduled_at: new Date(0) }),
    },
    auditLog: { create: async ({ data }: { data: unknown }) => void audits.push(data) },
  };
  const db = { $transaction: async (fn: (t: unknown) => unknown) => fn(tx) };
  return { svc: new OutboxCommandService(db as unknown as PrismaService), audits };
}

async function outcome(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return code(() => {
      throw e;
    });
  }
}

test('AC-ADM-02-07 requeue once with an audit row; repeats and moved events get 409', async () => {
  const row = {
    status: 'FAILED',
    attempts: 3,
    prior_attempts: 0,
    event_type: QUEUE_SMOKE_EVENT_TYPE,
  };
  const { svc, audits } = service(row);
  const input = {
    kind: 'requeue' as const,
    id: ID,
    body: '{"expected_attempts":3}',
    correlationId: '0912345678',
  };
  const done = await svc.run(ACTOR, input);
  assert.deepEqual(done, {
    id: ID,
    status: 'PENDING',
    attempts: 3,
    scheduled_at: new Date(0).toISOString(),
  });
  assert.equal(row.status, 'PENDING');
  assert.deepEqual([row.prior_attempts, row.attempts], [3, 0]);
  assert.equal(audits.length, 1);
  assert.deepEqual(audits[0], {
    merchant_id: null,
    user_id: ACTOR.userId,
    actor: ACTOR.userId,
    action: 'OUTBOX_EVENT_REQUEUED',
    entity_type: 'OutboxEvent',
    entity_id: ID,
    old_value: { status: 'FAILED', attempts: 3 },
    new_value: { status: 'PENDING', attempts: 3 },
    reason: null,
  });
  assert.equal(await outcome(svc.run(ACTOR, input)), '409 STALE_OUTBOX_EVENT');
  assert.equal(audits.length, 1);
});

test('AC-ADM-02-09 notification dead letters are discardable, not requeueable; unknown is 404', async () => {
  const row = {
    status: 'FAILED',
    attempts: 3,
    prior_attempts: 0,
    event_type: 'notification.dispatch',
  };
  const { svc, audits } = service(row);
  const base = { id: ID, body: '{"expected_attempts":3}', correlationId: ID };
  const requeue = svc.run(ACTOR, { ...base, kind: 'requeue' });
  assert.equal(await outcome(requeue), '409 OUTBOX_EVENT_NOT_REQUEUEABLE');
  const stale = svc.run(ACTOR, { ...base, kind: 'discard', body: '{"expected_attempts":2}' });
  assert.equal(await outcome(stale), '409 STALE_OUTBOX_EVENT');
  const done = await svc.run(ACTOR, { ...base, kind: 'discard' });
  assert.equal(done.status, 'DISCARDED');
  assert.equal(row.status, 'DISCARDED');
  assert.deepEqual(audits, [
    {
      merchant_id: null,
      user_id: ACTOR.userId,
      actor: ACTOR.userId,
      action: 'OUTBOX_EVENT_DISCARDED',
      entity_type: 'OutboxEvent',
      entity_id: ID,
      old_value: { status: 'FAILED', attempts: 3 },
      new_value: { status: 'DISCARDED', attempts: 3 },
      reason: `correlation_id:${ID}`,
    },
  ]);
  const missing = service(null).svc.run(ACTOR, { ...base, kind: 'discard' });
  assert.equal(await outcome(missing), '404 RESOURCE_NOT_FOUND');
});

/** smoke.worker.ts handleJobFailure: the new job's attemptsMade overwrites the outbox count. */
function workerFails(row: NonNullable<Row>, attemptsMade: number) {
  row.attempts = attemptsMade;
  row.status = attemptsMade >= 3 ? 'FAILED' : 'PROCESSING';
}

test('AC-ADM-02-07 D8 a replayed requeue never applies to the next dead letter', async () => {
  const row = {
    status: 'FAILED',
    attempts: 3,
    prior_attempts: 0,
    event_type: QUEUE_SMOKE_EVENT_TYPE,
  };
  const { svc, audits } = service(row);
  const input = {
    kind: 'requeue' as const,
    id: ID,
    body: '{"expected_attempts":3}',
    correlationId: ID,
  };
  assert.equal(await outcome(svc.run(ACTOR, input)), 'ok');
  // The dispatcher gives the new smoke job three BullMQ attempts; all of them fail.
  row.status = 'PROCESSING';
  for (const made of [1, 2, 3]) workerFails(row, made);
  assert.equal(row.status, 'FAILED');
  assert.equal(await outcome(svc.run(ACTOR, input)), '409 STALE_OUTBOX_EVENT');
  assert.equal(audits.length, 1);
  // The operator sees the grown count (3 + 3) and that command applies once.
  const next = { ...input, body: '{"expected_attempts":6}' };
  const done = await svc.run(ACTOR, next);
  assert.equal(done.attempts, 6);
  assert.equal(audits.length, 2);
  assert.deepEqual((audits[1] as { old_value: unknown }).old_value, {
    status: 'FAILED',
    attempts: 6,
  });
  assert.equal(await outcome(svc.run(ACTOR, next)), '409 STALE_OUTBOX_EVENT');
  assert.equal(await outcome(svc.run(ACTOR, input)), '409 STALE_OUTBOX_EVENT');
});

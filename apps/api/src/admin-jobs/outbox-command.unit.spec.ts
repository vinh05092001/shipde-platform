import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpException } from '@nestjs/common';
import { QUEUE_SMOKE_EVENT_TYPE } from '@shipde/contracts';
import type { PrismaService } from '../prisma/prisma.service';
import { commandText, rewriteCommandPath } from './outbox-command-body';
import { eventId, expectedVersion } from './outbox-command';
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

test('AC-ADM-02-10 the command body is exactly one integer expected_version', () => {
  assert.equal(expectedVersion('{"expected_version":3}'), 3n);
  assert.equal(expectedVersion(' {\n "expected_version" : 0 }\n'), 0n);
  assert.equal(expectedVersion('{"expected_version":999999999999999}'), 999999999999999n);
  for (const bad of [
    null,
    undefined,
    '',
    '{}',
    '{"expected_attempts":3}',
    '{"expected_version":3.0}',
    '{"expected_version":3e0}',
    '{"expected_version":-1}',
    '{"expected_version":03}',
    '{"expected_version":1000000000000000}',
    '{"expected_version":"3"}',
    '{"expected_version":2,"expected_version":3}',
    '{"expected_version":3,"x":1}',
    '[{"expected_version":3}]',
  ])
    assert.equal(
      code(() => expectedVersion(bad)),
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
  const body = Buffer.from('{"expected_version":3}');
  assert.equal(commandText('application/json; charset=UTF-8', body), '{"expected_version":3}');
  assert.equal(commandText('text/plain', body), null);
  assert.equal(commandText(undefined, body), null);
  assert.equal(commandText('application/json', Buffer.from([0x7b, 0xff, 0x7d])), null);
});

type Row = {
  status: string;
  attempts: number;
  version: bigint;
  event_type: string;
} | null;

/**
 * Any UPDATE of the row, as the 20261205090100 trigger does: the patch is applied and `version`
 * becomes the old version plus one, whatever the patch says about it.
 */
function touch(row: NonNullable<Row>, patch: Record<string, unknown>) {
  const version = row.version + 1n;
  Object.assign(row, patch);
  row.version = version;
}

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
            k === 'id' ? v === ID : (row as Record<string, unknown>)[k] === v
          );
        if (match) touch(row, data);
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

function smokeDeadLetter(version = 5n) {
  return { status: 'FAILED', attempts: 3, version, event_type: QUEUE_SMOKE_EVENT_TYPE };
}

function requeueAt(version: bigint) {
  return {
    kind: 'requeue' as const,
    id: ID,
    body: `{"expected_version":${version}}`,
    correlationId: ID,
  };
}

test('AC-ADM-02-07 requeue once with an audit row; repeats and moved events get 409', async () => {
  const row = smokeDeadLetter();
  const { svc, audits } = service(row);
  const input = { ...requeueAt(5n), correlationId: '0912345678' };
  const done = await svc.run(ACTOR, input);
  assert.deepEqual(done, {
    id: ID,
    status: 'PENDING',
    attempts: 0,
    version: 6,
    scheduled_at: new Date(0).toISOString(),
  });
  assert.equal(row.status, 'PENDING');
  // D8: a requeue starts a new round; attempts is the current round's count, not cumulative.
  assert.deepEqual([row.attempts, row.version], [0, 6n]);
  assert.equal(audits.length, 1);
  assert.deepEqual(audits[0], {
    merchant_id: null,
    user_id: ACTOR.userId,
    actor: ACTOR.userId,
    action: 'OUTBOX_EVENT_REQUEUED',
    entity_type: 'OutboxEvent',
    entity_id: ID,
    old_value: { status: 'FAILED', attempts: 3, version: 5 },
    new_value: { status: 'PENDING', attempts: 0, version: 6 },
    reason: null,
  });
  assert.equal(await outcome(svc.run(ACTOR, input)), '409 STALE_OUTBOX_EVENT');
  assert.equal(audits.length, 1);
});

test('AC-ADM-02-09 notification dead letters are discardable, not requeueable; unknown is 404', async () => {
  const row = { ...smokeDeadLetter(2n), event_type: 'notification.dispatch' };
  const { svc, audits } = service(row);
  const base = { id: ID, body: '{"expected_version":2}', correlationId: ID };
  const requeue = svc.run(ACTOR, { ...base, kind: 'requeue' });
  assert.equal(await outcome(requeue), '409 OUTBOX_EVENT_NOT_REQUEUEABLE');
  const stale = svc.run(ACTOR, { ...base, kind: 'discard', body: '{"expected_version":1}' });
  assert.equal(await outcome(stale), '409 STALE_OUTBOX_EVENT');
  const done = await svc.run(ACTOR, { ...base, kind: 'discard' });
  assert.equal(done.status, 'DISCARDED');
  assert.deepEqual([done.attempts, done.version], [3, 3]);
  assert.equal(row.status, 'DISCARDED');
  assert.deepEqual(audits, [
    {
      merchant_id: null,
      user_id: ACTOR.userId,
      actor: ACTOR.userId,
      action: 'OUTBOX_EVENT_DISCARDED',
      entity_type: 'OutboxEvent',
      entity_id: ID,
      old_value: { status: 'FAILED', attempts: 3, version: 2 },
      new_value: { status: 'DISCARDED', attempts: 3, version: 3 },
      reason: `correlation_id:${ID}`,
    },
  ]);
  const missing = service(null).svc.run(ACTOR, { ...base, kind: 'discard' });
  assert.equal(await outcome(missing), '404 RESOURCE_NOT_FOUND');
});

/** outbox.dispatcher.ts dispatchPending: claim to PROCESSING, then a failed enqueue. */
function enqueueFails(row: NonNullable<Row>) {
  touch(row, { status: 'PROCESSING' });
  const attempts = row.attempts + 1;
  touch(row, { status: attempts >= 3 ? 'FAILED' : 'PENDING', attempts });
}

/** smoke.worker.ts handleJobFailure: the new job's attemptsMade overwrites the outbox count. */
function workerFails(row: NonNullable<Row>, attemptsMade: number) {
  touch(row, { attempts: attemptsMade, status: attemptsMade >= 3 ? 'FAILED' : 'PROCESSING' });
}

test('AC-ADM-02-07 D8 r1: a replayed requeue never applies after three worker failures', async () => {
  const row = smokeDeadLetter();
  const { svc, audits } = service(row);
  const input = requeueAt(5n);
  assert.equal(await outcome(svc.run(ACTOR, input)), 'ok');
  // The dispatcher claims the event and the new smoke job fails its three BullMQ attempts.
  touch(row, { status: 'PROCESSING' });
  for (const made of [1, 2, 3]) workerFails(row, made);
  assert.deepEqual([row.status, row.attempts], ['FAILED', 3]);
  assert.equal(await outcome(svc.run(ACTOR, input)), '409 STALE_OUTBOX_EVENT');
  assert.equal(audits.length, 1);
  // The operator reloads, sees the current version, and that command applies once.
  const next = requeueAt(row.version);
  assert.equal(await outcome(svc.run(ACTOR, next)), 'ok');
  assert.equal(audits.length, 2);
  assert.equal(await outcome(svc.run(ACTOR, next)), '409 STALE_OUTBOX_EVENT');
  assert.equal(await outcome(svc.run(ACTOR, input)), '409 STALE_OUTBOX_EVENT');
  assert.equal(audits.length, 2);
});

test('AC-ADM-02-07 D8 r2: mixed enqueue and worker failures never bring back an old version', async () => {
  const row = smokeDeadLetter();
  const { svc, audits } = service(row);
  const seen: bigint[] = [];
  const first = requeueAt(5n);
  assert.equal(await outcome(svc.run(ACTOR, first)), 'ok');
  // Two failed enqueues (attempts 1, 2), then an enqueue that succeeds and a worker failure that
  // overwrites attempts with 1: the count goes down, the version still goes up.
  enqueueFails(row);
  seen.push(row.version);
  enqueueFails(row);
  seen.push(row.version);
  touch(row, { status: 'PROCESSING' });
  workerFails(row, 1);
  seen.push(row.version);
  assert.equal(row.attempts, 1);
  for (const made of [2, 3]) workerFails(row, made);
  assert.deepEqual([row.status, row.attempts], ['FAILED', 3]);
  assert.ok(seen.every((v, i) => i === 0 || v > seen[i - 1]));
  assert.ok(row.version > seen[2]);
  for (const stale of [first, requeueAt(6n), ...seen.map(requeueAt)])
    assert.equal(await outcome(svc.run(ACTOR, stale)), '409 STALE_OUTBOX_EVENT');
  assert.equal(audits.length, 1);
  // A change that leaves status and attempts as they were still moves the version.
  const before = row.version;
  touch(row, {});
  assert.equal(await outcome(svc.run(ACTOR, requeueAt(before))), '409 STALE_OUTBOX_EVENT');
  const discard = { ...requeueAt(row.version), kind: 'discard' as const };
  assert.equal(await outcome(svc.run(ACTOR, discard)), 'ok');
  assert.equal(audits.length, 2);
  assert.equal(await outcome(svc.run(ACTOR, discard)), '409 STALE_OUTBOX_EVENT');
  assert.equal(audits.length, 2);
});

import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { auditCorrelationReason } from '../audit/audit-correlation';
import { PrismaService } from '../prisma/prisma.service';
import { authorizePlatformAdmin, type PlatformActor } from './admin-jobs.service';
import {
  eventId,
  expectedVersion,
  notFound,
  notRequeueable,
  REQUEUEABLE_EVENT_TYPES,
  staleEvent,
  type OutboxCommandKind,
} from './outbox-command';
import { outboxVersion } from './outbox-view';

export type OutboxCommandInput = {
  kind: OutboxCommandKind;
  id: unknown;
  body: string | null | undefined;
  correlationId: string;
};

export type OutboxCommandResult = {
  id: string;
  status: 'PENDING' | 'DISCARDED';
  attempts: number;
  version: number;
  scheduled_at: string;
};

const AUDIT_ACTION = {
  requeue: 'OUTBOX_EVENT_REQUEUED',
  discard: 'OUTBOX_EVENT_DISCARDED',
} as const;

/** FEAT-ADM-02 A2: requeue or discard one dead-lettered outbox event, with an audit row. */
@Injectable()
export class OutboxCommandService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  /**
   * D10: READ COMMITTED, so the user lock below sees a suspension committed while it waited, and the
   * conditional update re-checks the row PostgreSQL locks for it. Database failures propagate to the
   * module filter (503).
   */
  async run(actor: PlatformActor, input: OutboxCommandInput): Promise<OutboxCommandResult> {
    return this.db.$transaction((tx) => this.apply(tx, actor, input), {
      isolationLevel: 'ReadCommitted',
    });
  }

  private async apply(
    tx: Prisma.TransactionClient,
    actor: PlatformActor,
    input: OutboxCommandInput
  ): Promise<OutboxCommandResult> {
    // D10: hold the operator's user row until commit, so a concurrent suspension or role change
    // waits for this command, or this command waits for it and then sees it.
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${actor.userId}::uuid FOR SHARE`;
    await authorizePlatformAdmin(tx, actor);
    // Validated only after authorization, so a non-operator learns nothing about the inputs.
    const id = eventId(input.id);
    const version = expectedVersion(input.body);
    const requeue = input.kind === 'requeue';
    const current = await tx.outboxEvent.findUnique({
      where: { id },
      select: { status: true, attempts: true, version: true, event_type: true },
    });
    if (!current) throw notFound();
    if (current.status !== 'FAILED' || current.version !== version) throw staleEvent();
    if (requeue && !REQUEUEABLE_EVENT_TYPES.includes(current.event_type)) throw notRequeueable();
    // D7: compare-and-set on status and version. The trigger bumps `version` on every UPDATE of the
    // row (dispatcher, worker or command), so any later change, including one that returns the
    // event to FAILED with the same attempts, makes this command stale. PostgreSQL re-checks the
    // condition on the locked row, so a concurrent command or worker update matches 0.
    const { count } = await tx.outboxEvent.updateMany({
      where: { id, status: 'FAILED', version },
      // D8: requeue starts a new dispatch round at 0 attempts (the dispatchers' limit is per round
      // and the smoke worker overwrites `attempts` with the new job's attemptsMade anyway).
      data: requeue
        ? { status: 'PENDING', scheduled_at: new Date(), attempts: 0 }
        : { status: 'DISCARDED' },
    });
    if (count === 0) throw staleEvent();
    const row = await tx.outboxEvent.findUniqueOrThrow({
      where: { id },
      select: { id: true, attempts: true, version: true, scheduled_at: true },
    });
    const status = requeue ? 'PENDING' : 'DISCARDED';
    const before = outboxVersion(version);
    const after = outboxVersion(row.version);
    // D11: a platform row (no shop). Only states and counts; no payload, error text or event type.
    await tx.auditLog.create({
      data: {
        merchant_id: null,
        user_id: actor.userId,
        actor: actor.userId,
        action: AUDIT_ACTION[input.kind],
        entity_type: 'OutboxEvent',
        entity_id: id,
        old_value: { status: 'FAILED', attempts: current.attempts, version: before },
        new_value: { status, attempts: row.attempts, version: after },
        reason: auditCorrelationReason(input.correlationId),
      },
    });
    return {
      id: row.id,
      status,
      attempts: row.attempts,
      version: after,
      scheduled_at: row.scheduled_at.toISOString(),
    };
  }
}

import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { auditCorrelationReason } from '../audit/audit-correlation';
import { PrismaService } from '../prisma/prisma.service';
import { authorizePlatformAdmin, type PlatformActor } from './admin-jobs.service';
import {
  eventId,
  expectedAttempts,
  notFound,
  notRequeueable,
  REQUEUEABLE_EVENT_TYPES,
  staleEvent,
  type OutboxCommandKind,
} from './outbox-command';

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
    const attempts = expectedAttempts(input.body);
    const now = new Date();
    const requeue = input.kind === 'requeue';
    // D7: compare-and-set on the dead letter the operator saw; a repeat or a moved event matches 0.
    const { count } = await tx.outboxEvent.updateMany({
      where: {
        id,
        status: 'FAILED',
        attempts,
        ...(requeue && { event_type: { in: [...REQUEUEABLE_EVENT_TYPES] } }),
      },
      data: requeue ? { status: 'PENDING', scheduled_at: now } : { status: 'DISCARDED' },
    });
    if (count === 0) {
      const current = await tx.outboxEvent.findUnique({
        where: { id },
        select: { status: true, attempts: true, event_type: true },
      });
      if (!current) throw notFound();
      const sameDeadLetter = current.status === 'FAILED' && current.attempts === attempts;
      if (requeue && sameDeadLetter && !REQUEUEABLE_EVENT_TYPES.includes(current.event_type))
        throw notRequeueable();
      throw staleEvent();
    }
    const row = await tx.outboxEvent.findUniqueOrThrow({
      where: { id },
      select: { id: true, status: true, attempts: true, scheduled_at: true },
    });
    const status = requeue ? 'PENDING' : 'DISCARDED';
    // D11: a platform row (no shop). Only states and counts; no payload, error text or event type.
    await tx.auditLog.create({
      data: {
        merchant_id: null,
        user_id: actor.userId,
        actor: actor.userId,
        action: AUDIT_ACTION[input.kind],
        entity_type: 'OutboxEvent',
        entity_id: id,
        old_value: { status: 'FAILED', attempts },
        new_value: { status, attempts: row.attempts },
        reason: auditCorrelationReason(input.correlationId),
      },
    });
    return {
      id: row.id,
      status,
      attempts: row.attempts,
      scheduled_at: row.scheduled_at.toISOString(),
    };
  }
}

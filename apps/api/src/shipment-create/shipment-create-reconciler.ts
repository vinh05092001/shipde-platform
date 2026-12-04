import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { ShipmentCreateCommand } from '@prisma/client';
import { formatStructuredLog } from '@shipde/config';
import { PrismaService } from '../prisma/prisma.service';
import { runWithTenant } from '../prisma/tenant-context';
import { CARRIER_CREATE_GATEWAY, type CarrierCreateGateway } from './carrier-create-gateway';
import { UNKNOWN, lookupStep, settleCommand } from './shipment-create-outcome';
import { CLAIM_LEASE_MS, needsReconcile, type ReconcileStep } from './shipment-create-policy';

/** Once a minute: the reconciliation window is five minutes, so a found order is seen in time. */
export const RECONCILER_INTERVAL_MS = 60_000;
/** Commands per tick, oldest first; the rest are reached on later ticks. */
export const RECONCILER_BATCH = 50;

/**
 * What the background reconciler does with a lookup step (FEAT-SHP-02 D13). It never sends a
 * create: a retry needs an operator's replay under that operator's account grant (D4, D5).
 */
export function backgroundAction(step: ReconcileStep): 'CREATED' | 'MANUAL' | 'KEEP' {
  if (step.step === 'CREATED') return 'CREATED';
  return step.step === 'MANUAL' ? 'MANUAL' : 'KEEP';
}

/**
 * FEAT-SHP-02 D13: reconciles create commands whose outcome is unknown without a user request.
 * Runs in the API process like the other maintenance timers; a tick still running skips the next.
 */
@Injectable()
export class ShipmentCreateReconciler implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(CARRIER_CREATE_GATEWAY) private readonly gateway: CarrierCreateGateway
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.tick(), RECONCILER_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const run = await this.sweep();
      if (run.failed) this.log('shipment create reconcile skipped commands', run);
    } catch (err) {
      this.log('shipment create reconcile failed', { error: errorClass(err) });
    } finally {
      this.running = false;
    }
  }

  /**
   * One pass over open commands across shops, each reconciled under its own tenant. `merchants`
   * narrows a run to given shops (tests); the timer passes none.
   */
  async sweep({
    limit = RECONCILER_BATCH,
    merchants,
  }: {
    limit?: number;
    merchants?: string[];
  } = {}) {
    const leased = new Date(Date.now() - CLAIM_LEASE_MS);
    const due = await this.db.shipmentCreateCommand.findMany({
      where: {
        manual_reconciliation: false,
        OR: [
          { status: 'CREATE_OUTCOME_UNKNOWN' },
          { status: 'CREATING', claimed_at: { lte: leased } },
        ],
        ...(merchants && { merchant_id: { in: merchants } }),
      },
      orderBy: { updated_at: 'asc' },
      take: limit,
    });
    const run = { seen: due.length, settled: 0, failed: 0 };
    for (const command of due) {
      try {
        if (await runWithTenant(command.merchant_id, () => this.reconcile(command)))
          run.settled += 1;
      } catch {
        // One command's failure must not hold back the others; the next tick retries it.
        run.failed += 1;
      }
    }
    return run;
  }

  /** Returns true when the command's state changed. */
  async reconcile(command: ShipmentCreateCommand): Promise<boolean> {
    if (!needsReconcile(command, Date.now())) return false;
    const ctx = { cid: randomUUID(), user_id: null };
    const changed = (now: ShipmentCreateCommand) =>
      now.updated_at.getTime() !== command.updated_at.getTime();
    let current = command;
    // A claim past its lease without an outcome is unknown; that is recorded (and notified) first.
    if (current.status === 'CREATING')
      current = await settleCommand(this.db, current, UNKNOWN, ctx);
    if (current.status !== 'CREATE_OUTCOME_UNKNOWN' || current.manual_reconciliation)
      return changed(current);
    const step = await lookupStep(this.db, this.gateway, current);
    const action = backgroundAction(step);
    if (action === 'KEEP') return changed(current);
    const result =
      step.step === 'CREATED'
        ? { status: 'CREATED' as const, waybill_code: step.waybill_code, failure_code: null }
        : UNKNOWN;
    const settled = await settleCommand(this.db, current, result, ctx, {
      manual: action === 'MANUAL',
    });
    return changed(settled);
  }

  private log(message: string, metadata: Record<string, unknown>) {
    console.error(formatStructuredLog({ level: 'error', service: 'api', message, metadata }));
  }
}

/** Only the error class: driver messages can echo query arguments. */
const errorClass = (err: unknown) => (err as object)?.constructor?.name ?? 'unknown';

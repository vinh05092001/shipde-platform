import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { ShipmentUpdateCommand } from '@prisma/client';
import { formatStructuredLog } from '@shipde/config';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import { runWithTenant } from '../prisma/tenant-context';
import { withDeadline } from '../shipment-create/carrier-create-gateway';
import { activeAccount } from '../shipment-create/shipment-create-account';
import { CLAIM_LEASE_MS, clientReference } from '../shipment-create/shipment-create-policy';
import { versionContent } from '../shipment-drafts/shipment-draft-access';
import {
  CARRIER_UPDATE_GATEWAY,
  normalizeUpdateLookup,
  type CarrierUpdateGateway,
} from './carrier-update-gateway';
import { settleUpdate, UNKNOWN_RESULT } from './shipment-update-outcome';
import {
  needsUpdateReconcile,
  reconcileStep,
  stepResult,
  type ReconcileStep,
} from './shipment-update-reconcile';

/** Once a minute, as the FEAT-SHP-02 reconciler; the window is five minutes. */
export const UPDATE_RECONCILER_INTERVAL_MS = 60_000;
/** Commands per tick, oldest first; the rest are reached on later ticks. */
export const UPDATE_RECONCILER_BATCH = 50;
const UNANSWERED = { kind: 'UNKNOWN' } as const;

/**
 * FEAT-SHP-05 A2 D12: settles unknown carrier updates from the carrier's current state without a
 * user request. Runs in the API process like the other maintenance timers; a tick still running
 * skips the next. It never sends an update.
 */
@Injectable()
export class ShipmentUpdateReconciler implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(CARRIER_UPDATE_GATEWAY) private readonly gateway: CarrierUpdateGateway
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.tick(), UPDATE_RECONCILER_INTERVAL_MS);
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
      if (run.failed) this.log('shipment update reconcile skipped commands', run);
    } catch (err) {
      this.log('shipment update reconcile failed', { error: errorClass(err) });
    } finally {
      this.running = false;
    }
  }

  /**
   * One pass over open commands across shops, each reconciled under its own tenant. `merchants`
   * narrows a run to given shops (tests); the timer passes none.
   */
  async sweep({
    limit = UPDATE_RECONCILER_BATCH,
    merchants,
  }: {
    limit?: number;
    merchants?: string[];
  } = {}) {
    const leased = new Date(Date.now() - CLAIM_LEASE_MS);
    const due = await this.db.shipmentUpdateCommand.findMany({
      where: {
        manual_reconciliation: false,
        OR: [
          { status: 'UPDATE_OUTCOME_UNKNOWN' },
          { status: 'UPDATING', created_at: { lte: leased } },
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
  async reconcile(command: ShipmentUpdateCommand): Promise<boolean> {
    if (!needsUpdateReconcile(command, Date.now())) return false;
    const ctx = { cid: randomUUID(), user_id: null };
    const changed = (now: ShipmentUpdateCommand) =>
      now.updated_at.getTime() !== command.updated_at.getTime();
    let current = command;
    // A call abandoned past its lease has no outcome; it is recorded as unknown first.
    if (current.status === 'UPDATING')
      current = await settleUpdate(this.db, current, UNKNOWN_RESULT, ctx, { reconciled: true });
    if (current.status !== 'UPDATE_OUTCOME_UNKNOWN' || current.manual_reconciliation)
      return changed(current);
    const step = await this.lookupStep(current);
    if (step.step === 'WAIT') return changed(current);
    const mode = { from: ['UPDATE_OUTCOME_UNKNOWN' as const], reconciled: true };
    const settled =
      step.step === 'MANUAL'
        ? await settleUpdate(this.db, current, UNKNOWN_RESULT, ctx, { ...mode, manual: true })
        : await settleUpdate(
            this.db,
            current,
            stepResult(step, current.price_affecting),
            ctx,
            mode
          );
    return changed(settled);
  }

  /**
   * Reads the shipment's waybill, its still-usable account and both content versions in one
   * snapshot, then asks the carrier outside it, bounded by the carrier deadline.
   */
  private async lookupStep(command: ShipmentUpdateCommand): Promise<ReconcileStep> {
    const { merchant_id, draft_id } = command;
    const facts = await inScopeSnapshot(this.db, async (tx) => {
      const draft = await tx.shipmentDraft.findFirst({
        where: { id: draft_id, merchant_id },
        include: { create_command: true },
      });
      const created = draft?.create_command;
      if (!created?.waybill_code) return null;
      const account = await activeAccount(tx, merchant_id, created.carrier_account_id);
      if (!account || !this.gateway.supportsLookup(account.carrier_code)) return null;
      const rows = await tx.shipmentDraftVersion.findMany({
        where: {
          draft_id,
          merchant_id,
          version: { in: [command.base_version, command.new_version] },
        },
      });
      const before = rows.find((row) => row.version === command.base_version);
      const after = rows.find((row) => row.version === command.new_version);
      if (!before || !after) return null;
      const request = Object.freeze({
        merchant_id,
        carrier_account_id: account.id,
        carrier_code: account.carrier_code,
        environment: account.environment,
        waybill_code: created.waybill_code,
        client_reference: clientReference(created.id),
      });
      return { request, before: versionContent(before), after: versionContent(after) };
    });
    // No waybill, usable account, lookup adapter or version row: only a person can decide.
    if (!facts) return { step: 'MANUAL' };
    const lookup = await withDeadline(
      () => this.gateway.lookup(facts.request),
      normalizeUpdateLookup,
      UNANSWERED
    );
    return reconcileStep(
      lookup,
      command.changed_fields,
      facts.before,
      facts.after,
      command.created_at,
      Date.now()
    );
  }

  private log(message: string, metadata: Record<string, unknown>) {
    console.error(formatStructuredLog({ level: 'error', service: 'api', message, metadata }));
  }
}

/** Only the error class: driver messages can echo query arguments. */
const errorClass = (err: unknown) => (err as object)?.constructor?.name ?? 'unknown';

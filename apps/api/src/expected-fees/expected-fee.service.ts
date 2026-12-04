import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import type { RateActor } from '../rate-versions/rate-versions.service';
import { readTrackingActor } from '../tracking/tracking-actor';
import { type FeeRead, readFeeInputs } from './expected-fee-inputs';
import { readApprovedVersion } from './expected-fee-approved';
import { feeViewWith } from './expected-fee-approved-view';

/** RBAC matrix "Run/review audit" plus "View contract rates": the result reveals tier prices (D2). */
export const RUN_AUDIT_PERMISSION = 'reconciliation:run_review_audit';
export const VIEW_RATES_PERMISSION = 'reconciliation:view_contract_rates';
const DENIED = 'Bạn không có quyền xem cước dự kiến';

type Tx = Prisma.TransactionClient;
type LiveActor = Awaited<ReturnType<typeof readTrackingActor>>['actor'];

/** One shipment's fee inputs, read in the caller's snapshot after session, permissions and scope. */
export interface FeeSnapshot {
  tx: Tx;
  actor: LiveActor;
  shipment: FeeRead['shipment'];
  /** FEAT-AUD-08 snapshots the whole read (origin, destination, rate date) into a run. */
  inputs: FeeRead;
}

/** FEAT-AUD-01: one shipment's expected freight from its approved rate version or rate card. Read-only. */
@Injectable()
export class ExpectedFeeService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async read(actor: ActorContext, id: string, correlationId: string) {
    // A2 (D10): the approved version is read in the same snapshot as the shipment and the card.
    return this.readShipment(actor, id, correlationId, 'EXPECTED_FEE_READ_DENIED', async (s) =>
      feeViewWith(
        s.inputs,
        await readApprovedVersion(s.tx, s.actor as RateActor, s.shipment, s.inputs.rate_date)
      )
    );
  }

  /**
   * One RepeatableRead snapshot: session, grants, scope, shipment, rate card and tiers agree, and
   * `build` reads anything else in the same snapshot (FEAT-AUD-03 reuses it). A null from `build`
   * is a denial like a foreign shipment. A null `correlationId` keeps the denial audit free of
   * any correlation value (FEAT-AUD-03 AC-AUD-03-04).
   */
  async readShipment<T>(
    actor: ActorContext,
    id: string,
    correlationId: string | null,
    deniedAction: string,
    build: (s: FeeSnapshot) => T | null | Promise<T | null>
  ): Promise<{ view: T; evaluated_at: string }> {
    const merchant_id = actor.merchantId;
    const outcome = await inScopeSnapshot(this.db, async (tx) => {
      const snap = await this.snapshot(tx, actor, id);
      const view = snap && (await build(snap));
      if (view === null || view === undefined) return null;
      const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
      return { view, evaluated_at: now.toISOString() };
    });
    if (outcome) return outcome;
    // Foreign, missing and out-of-scope shipments are refused alike; the denial names no foreign row.
    await this.db.auditLog.create({
      data: {
        merchant_id,
        user_id: actor.userId,
        actor: actor.userId,
        action: deniedAction,
        entity_type: 'Shipment',
        entity_id: isUuid(id) ? id.toLowerCase() : 'invalid-id',
        // A client correlation id may hold a phone number: only a UUID is kept (no PII in audit).
        new_value: {
          correlation_id: correlationId && isUuid(correlationId) ? correlationId : null,
        },
      },
    });
    throw new CanonicalApiException(
      HttpStatus.NOT_FOUND,
      'RESOURCE_NOT_FOUND',
      'Không tìm thấy vận đơn'
    );
  }

  private async snapshot(
    tx: Tx,
    sessionActor: ActorContext,
    id: string
  ): Promise<FeeSnapshot | null> {
    const { actor, permissions } = await readTrackingActor(
      tx,
      this.rbac,
      sessionActor,
      RUN_AUDIT_PERMISSION,
      DENIED
    );
    if (!permissions.has(VIEW_RATES_PERMISSION))
      throw new CanonicalApiException(403, 'FORBIDDEN', DENIED);
    const inputs = await readFeeInputs(tx, actor, permissions, id);
    if (!inputs) return null;
    return { tx, actor, shipment: inputs.shipment, inputs };
  }
}

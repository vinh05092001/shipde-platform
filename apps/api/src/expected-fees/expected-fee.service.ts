import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readTrackingActor } from '../tracking/tracking-actor';
import { readFeeInputs } from './expected-fee-inputs';
import { expectedFeeView } from './expected-fee-view';

/** RBAC matrix "Run/review audit" plus "View contract rates": the result reveals tier prices (D2). */
export const RUN_AUDIT_PERMISSION = 'reconciliation:run_review_audit';
export const VIEW_RATES_PERMISSION = 'reconciliation:view_contract_rates';
const DENIED = 'Bạn không có quyền xem cước dự kiến';

/** FEAT-AUD-01 A1: one shipment's expected base freight from the shop's rate card. Read-only. */
@Injectable()
export class ExpectedFeeService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async read(actor: ActorContext, id: string, correlationId: string) {
    const merchant_id = actor.merchantId;
    // One RepeatableRead snapshot: session, grants, scope, shipment, rate card and tiers agree.
    const outcome = await inScopeSnapshot(this.db, (tx) => this.snapshot(tx, actor, id));
    if (outcome) return outcome;
    // Foreign, missing and out-of-scope shipments are refused alike; the denial names no foreign row.
    await this.db.auditLog.create({
      data: {
        merchant_id,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'EXPECTED_FEE_READ_DENIED',
        entity_type: 'Shipment',
        entity_id: isUuid(id) ? id.toLowerCase() : 'invalid-id',
        // A client correlation id may hold a phone number: only a UUID is kept (no PII in audit).
        new_value: { correlation_id: isUuid(correlationId) ? correlationId : null },
      },
    });
    throw new CanonicalApiException(
      HttpStatus.NOT_FOUND,
      'RESOURCE_NOT_FOUND',
      'Không tìm thấy vận đơn'
    );
  }

  private async snapshot(tx: Prisma.TransactionClient, sessionActor: ActorContext, id: string) {
    const { actor, permissions } = await readTrackingActor(
      tx,
      this.rbac,
      sessionActor,
      RUN_AUDIT_PERMISSION,
      DENIED
    );
    if (!permissions.has(VIEW_RATES_PERMISSION))
      throw new CanonicalApiException(403, 'FORBIDDEN', DENIED);
    const read = await readFeeInputs(tx, actor, permissions, id);
    if (!read) return null;
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    return {
      view: expectedFeeView(read),
      evaluated_at: now.toISOString(),
    };
  }
}

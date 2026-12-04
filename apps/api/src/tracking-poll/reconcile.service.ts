import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { authorizePlatformAdmin, type PlatformActor } from '../admin-jobs/admin-jobs.service';
import { auditCorrelationReason } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { PrismaService } from '../prisma/prisma.service';
import { expediteShop } from './poll-store';
import { TrackingPoller, type PollRunOutcome } from './tracking-poller';

export const RECONCILE_AUDIT_ACTION = 'TRACKING_RECONCILIATION_REQUESTED';

export type ReconcileInput = { merchantId: unknown; correlationId: string };
export type ReconcileResult = Omit<PollRunOutcome, 'runId'> & {
  merchant_id: string;
  run_id: string;
  expedited: number;
};

function shopNotFound() {
  return new CanonicalApiException(404, 'SHOP_NOT_FOUND', 'Không tìm thấy cửa hàng');
}

function pollingUnavailable() {
  return new CanonicalApiException(
    409,
    'TRACKING_POLL_UNAVAILABLE',
    'Chưa cấu hình nhà vận chuyển nào để đồng bộ hành trình'
  );
}

/**
 * FEAT-TRK-02 A2b: a platform operator reconciles one shop's tracking now (runbook "webhook
 * backlog"). Authorization, the shop check, the pull-forward and the audit row commit together
 * before any carrier call; the A1 engine then polls that shop with every A1/A2 bound (D15).
 */
@Injectable()
export class TrackingReconcileService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(TrackingPoller) private readonly poller: TrackingPoller
  ) {}

  async reconcile(actor: PlatformActor, input: ReconcileInput): Promise<ReconcileResult> {
    const { merchantId, expedited } = await this.db.$transaction(
      (tx) => this.accept(tx, actor, input),
      { isolationLevel: 'ReadCommitted' }
    );
    const { runId, ...outcome } = await this.poller.run({ merchantId });
    return { merchant_id: merchantId, run_id: runId, expedited, ...outcome };
  }

  private async accept(tx: Prisma.TransactionClient, actor: PlatformActor, input: ReconcileInput) {
    // FEAT-ADM-02 D10: hold the operator's user row until commit, so a concurrent suspension or
    // role change waits for this command, or this command waits for it and then sees it.
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${actor.userId}::uuid FOR SHARE`;
    await authorizePlatformAdmin(tx, actor);
    // Validated only after authorization, so a non-operator learns nothing about shops (D14).
    if (!isUuid(input.merchantId)) throw shopNotFound();
    const merchantId = input.merchantId.toLowerCase();
    const shop = await tx.merchant.findUnique({ where: { id: merchantId }, select: { id: true } });
    if (!shop) throw shopNotFound();
    // D17: nothing is written when no carrier is polled at all.
    if (!this.poller.polling) throw pollingUnavailable();
    const expedited = await expediteShop(tx, merchantId);
    // D16: shop-scoped, counts only; no tracking code, scan or carrier answer.
    await tx.auditLog.create({
      data: {
        merchant_id: merchantId,
        user_id: actor.userId,
        actor: actor.userId,
        action: RECONCILE_AUDIT_ACTION,
        entity_type: 'Merchant',
        entity_id: merchantId,
        new_value: { expedited },
        reason: auditCorrelationReason(input.correlationId),
      },
    });
    return { merchantId, expedited };
  }
}

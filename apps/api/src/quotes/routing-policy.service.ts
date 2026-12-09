import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import {
  EDIT_PERMISSION,
  VIEW_PERMISSION,
  assertLiveActor,
  auditCorrelationId,
  type WeightsActor,
} from '../recommendation-weights/weights-access';
import type { RoutingPolicyInput } from './routing-policy-input';
import { type RoutingPolicy, toPolicy } from './routing-settings';
import { requireCapability } from '../auth/capability-gate';

/** D8: read with shipment:quote_carrier, save with iam:shop_config (the SEL-02 permissions). */
export const POLICY_VIEW_PERMISSION = VIEW_PERMISSION;
export const POLICY_EDIT_PERMISSION = EDIT_PERMISSION;

export function policyForbidden(): never {
  throw new CanonicalApiException(
    403,
    'FORBIDDEN',
    'Bạn không có quyền với chính sách tự động chọn hãng'
  );
}

/** FEAT-SEL-03 A2: the shop's versioned auto-routing policy (D7, D8). */
@Injectable()
export class RoutingPolicyService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** One repeatable-read snapshot of session, user, permissions and policy; plain reads only. */
  async current(actor: WeightsActor): Promise<RoutingPolicy> {
    return this.db.$transaction(
      async (tx) => {
        await assertLiveActor(tx, actor);
        const permissions = await this.rbac.getActorPermissions(actor, tx);
        if (!permissions.includes(POLICY_VIEW_PERMISSION)) policyForbidden();
        const row = await tx.routingPolicyVersion.findFirst({
          where: { merchant_id: actor.merchantId },
          orderBy: { version: 'desc' },
        });
        return toPolicy(row);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }

  /**
   * Saves the next version under a lock on the shop row, re-reading the editor grant under row
   * locks; applies only when `expected_version` is still current (D7), with a masked audit row.
   */
  async save(
    actor: WeightsActor,
    input: RoutingPolicyInput,
    correlationId: string
  ): Promise<RoutingPolicy> {
    const { merchantId, userId } = actor;
    const { expected_version, enabled, strategy } = input;
    try {
      return await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
        const { permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
        // The locked recheck omits the inactivity limit; apply the full session rule as well.
        await assertLiveActor(tx, actor);
        if (!permSet.has(POLICY_EDIT_PERMISSION)) policyForbidden();
        // FEAT-ADM-06 D4: enabling the shop policy needs AUTO_ROUTING; disabling never does.
        if (enabled) await requireCapability(tx, merchantId, 'AUTO_ROUTING', actor);
        const last = await tx.routingPolicyVersion.findFirst({
          where: { merchant_id: merchantId },
          orderBy: { version: 'desc' },
          select: { version: true },
        });
        const current = last?.version ?? 0;
        if (expected_version !== current) {
          throw new CanonicalApiException(
            409,
            'CONFLICT',
            'Chính sách đã được người khác thay đổi, hãy tải lại trước khi lưu'
          );
        }
        const row = await tx.routingPolicyVersion.create({
          data: {
            merchant_id: merchantId,
            version: current + 1,
            enabled,
            strategy,
            created_by: userId,
          },
        });
        const auditCorrelation = auditCorrelationId(correlationId);
        const metadata = {
          correlation_id: auditCorrelation,
          previous_version: current,
          version: row.version,
          enabled: row.enabled,
          strategy: row.strategy,
        };
        await tx.auditLog.create({
          data: {
            merchant_id: merchantId,
            user_id: userId,
            actor: userId,
            action: 'routing_policy.version_saved',
            entity_type: 'routing_policy',
            entity_id: row.id,
            new_value: redactSensitiveData(metadata) as Prisma.InputJsonObject,
            reason: auditCorrelation && `correlation_id:${auditCorrelation}`,
          },
        });
        return toPolicy(row);
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new CanonicalApiException(
          409,
          'CONFLICT',
          'Phiên bản vừa được lưu, hãy thử lại',
          true
        );
      }
      throw err;
    }
  }
}

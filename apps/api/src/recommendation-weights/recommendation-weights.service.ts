import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type RecommendationWeightVersion } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import type { RecommendationWeights } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import {
  EDIT_PERMISSION,
  VIEW_PERMISSION,
  assertLiveActor,
  auditCorrelationId,
  forbidden,
  type WeightsActor,
} from './weights-access';
import { DEFAULT_WEIGHTS, type WeightsInput } from './weights-input';

/** The stored version, or the shop-independent default (version 0, D3) when none is saved. */
export function toWeights(row: RecommendationWeightVersion | null): RecommendationWeights {
  if (!row) {
    return {
      id: null,
      version: 0,
      source: 'DEFAULT',
      ...DEFAULT_WEIGHTS,
      created_by: null,
      created_at: null,
    };
  }
  return {
    id: row.id,
    version: row.version,
    source: 'SHOP',
    cost_weight: row.cost_weight,
    speed_weight: row.speed_weight,
    reliability_weight: row.reliability_weight,
    created_by: row.created_by,
    created_at: row.created_at.toISOString(),
  };
}

/** FEAT-SEL-02 A1: the shop's versioned recommendation weight profile. */
@Injectable()
export class RecommendationWeightsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * Reads the current profile in one repeatable-read snapshot together with the session, user and
   * permission rows, using plain reads only: no row locks on a read path (D6).
   */
  async current(actor: WeightsActor): Promise<RecommendationWeights> {
    return this.db.$transaction(
      async (tx) => {
        await assertLiveActor(tx, actor);
        const permissions = await this.rbac.getActorPermissions(actor, tx);
        if (!permissions.includes(VIEW_PERMISSION)) forbidden();
        const row = await tx.recommendationWeightVersion.findFirst({
          where: { merchant_id: actor.merchantId },
          orderBy: { version: 'desc' },
        });
        return toWeights(row);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead }
    );
  }

  /**
   * Saves the next version under a lock on the shop row. The editor grant is re-read under row locks
   * after the shop lock, and the save applies only when `expected_version` is still the current
   * version (D4), so two editors cannot silently overwrite each other.
   */
  async save(actor: WeightsActor, input: WeightsInput, correlationId: string) {
    const { merchantId, userId } = actor;
    const { expected_version, ...weights } = input;
    try {
      return await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
        const { permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
        // The locked recheck omits the inactivity limit; apply the full session rule as well.
        await assertLiveActor(tx, actor);
        if (!permSet.has(EDIT_PERMISSION)) forbidden();
        const last = await tx.recommendationWeightVersion.findFirst({
          where: { merchant_id: merchantId },
          orderBy: { version: 'desc' },
          select: { version: true },
        });
        const current = last?.version ?? 0;
        if (expected_version !== current) {
          throw new CanonicalApiException(
            409,
            'CONFLICT',
            'Trọng số đã được người khác thay đổi, hãy tải lại trước khi lưu'
          );
        }
        const row = await tx.recommendationWeightVersion.create({
          data: { ...weights, merchant_id: merchantId, version: current + 1, created_by: userId },
        });
        const auditCorrelation = auditCorrelationId(correlationId);
        const metadata = {
          correlation_id: auditCorrelation,
          previous_version: current,
          version: row.version,
          cost_weight: row.cost_weight,
          speed_weight: row.speed_weight,
          reliability_weight: row.reliability_weight,
        };
        await tx.auditLog.create({
          data: {
            merchant_id: merchantId,
            user_id: userId,
            actor: userId,
            action: 'recommendation_weights.version_saved',
            entity_type: 'recommendation_weights',
            entity_id: row.id,
            new_value: redactSensitiveData(metadata) as Prisma.InputJsonObject,
            reason: auditCorrelation && `correlation_id:${auditCorrelation}`,
          },
        });
        return toWeights(row);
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

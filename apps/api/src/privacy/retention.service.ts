import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type RetentionPolicy as RetentionRow } from '@prisma/client';
import type { RetentionPolicy } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { assertLiveSession } from '../tracking/tracking-actor';
import { DATA_CLASSES, isUuid, type DataClass, type RetentionInput } from './retention-input';

/** D5: shop configuration viewers read; only the shop configuration grant changes a period. */
export const VIEW_PERMISSION = 'iam:shop_view';
export const CONFIG_PERMISSION = 'iam:shop_config';

/** The session actor with its tenant resolved; platform sessions without a shop never get here. */
export type RetentionActor = ActorContext & { merchantId: string; userId: string };

const forbidden = () =>
  new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền với cấu hình lưu trữ dữ liệu');

function toPolicy(dataClass: DataClass, row: RetentionRow | undefined): RetentionPolicy {
  return {
    data_class: dataClass,
    retention_days: row?.retention_days ?? null,
    updated_by: row?.updated_by ?? null,
    updated_at: row?.updated_at.toISOString() ?? null,
  };
}

/** FEAT-SEC-01 A1: per-shop retention periods per data class (configuration only, no deletion). */
@Injectable()
export class RetentionService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * Every data class, in contract order, with the shop's period or null. The session, user and
   * grant are re-read with ordinary reads in the same RepeatableRead snapshot as the rows (D6).
   */
  async list(actor: RetentionActor): Promise<RetentionPolicy[]> {
    return this.db.$transaction(
      async (tx) => {
        await assertLiveSession(tx, actor);
        const perms = await this.rbac.getActorPermissions(actor, tx, { tenantPinned: true });
        if (!perms.includes(VIEW_PERMISSION)) throw forbidden();
        const rows = await tx.retentionPolicy.findMany({
          where: { merchant_id: actor.merchantId },
        });
        const byClass = new Map(rows.map((row) => [row.data_class, row]));
        return DATA_CLASSES.map((dataClass) => toPolicy(dataClass, byClass.get(dataClass)));
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  /**
   * Sets one data class's period (D4). READ COMMITTED: the shop row lock serializes writers of a
   * shop, and the statements after it see a row another writer committed while this one waited.
   * The grant is re-read under row locks after the shop lock. An unchanged value (a missing row
   * counts as null) writes nothing.
   */
  async set(actor: RetentionActor, input: RetentionInput, correlationId: string) {
    const { merchantId, userId } = actor;
    try {
      return await this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
          const { permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
          await assertLiveSession(tx, actor);
          if (!permSet.has(CONFIG_PERMISSION)) throw forbidden();
          const key = { merchant_id: merchantId, data_class: input.data_class };
          const where = { merchant_id_data_class: key };
          const before = await tx.retentionPolicy.findUnique({ where });
          // A missing row is the period null: setting an unset class to null writes nothing.
          if ((before?.retention_days ?? null) === input.retention_days) {
            return toPolicy(input.data_class, before ?? undefined);
          }
          const data = { retention_days: input.retention_days, updated_by: userId };
          const row = before
            ? await tx.retentionPolicy.update({ where, data })
            : await tx.retentionPolicy.create({ data: { ...key, ...data } });
          // Structured values only; a client correlation id is kept only when it is a UUID.
          await tx.auditLog.create({
            data: {
              merchant_id: merchantId,
              user_id: userId,
              actor: userId,
              action: 'privacy.retention_policy_set',
              entity_type: 'retention_policy',
              entity_id: row.id,
              old_value: {
                data_class: input.data_class,
                retention_days: before?.retention_days ?? null,
              },
              new_value: {
                data_class: input.data_class,
                retention_days: row.retention_days,
                ...(isUuid(correlationId) && { correlation_id: correlationId }),
              },
            },
          });
          return toPolicy(input.data_class, row);
        },
        { isolationLevel: 'ReadCommitted' }
      );
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new CanonicalApiException(
          409,
          'CONFLICT',
          'Cấu hình vừa được đổi, hãy thử lại',
          true
        );
      }
      throw err;
    }
  }
}

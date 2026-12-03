import { Injectable, Inject, HttpStatus } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  BulkItemStatus,
  BulkEntityType,
  BulkActionType,
  type BulkActionItemResult,
  type BulkActionResponse,
} from '@shipde/contracts';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { CanonicalApiException } from '../auth/auth.service';
import { SessionService } from '../session/session.service';
import { type ValidatedBulkActionDto, validateBulkIdempotencyKey } from './bulk.dto';
import {
  batchResult,
  finishBatch,
  lockMerchant,
  reserveBatch,
  replayItems,
} from './bulk-batch.store';
import { executeUserItem, type BulkActor } from './bulk-user.executor';
import { executeScopeItem } from './bulk-scope.executor';
import { auditUserExport, exportUsers } from './bulk-export';

@Injectable()
export class BulkService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RbacService) private readonly rbacService: RbacService,
    @Inject(SessionService) private readonly sessionService: SessionService
  ) {}

  async executeBulkAction(
    merchantId: string,
    actor: ActorContext,
    dto: ValidatedBulkActionDto,
    clientIp: string,
    correlationId: string,
    idempotencyKeyHeader?: string
  ): Promise<BulkActionResponse> {
    if (dto.entity_type !== BulkEntityType.USERS) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'UNSUPPORTED_BULK_ENTITY',
        `Loại thực thể '${dto.entity_type}' không được hỗ trợ`
      );
    }
    if (!Object.values(BulkActionType).includes(dto.action)) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Tác vụ không được hỗ trợ'
      );
    }
    if (!(await this.rbacService.actorHasPermissions(actor, ['iam:manage_users']))) {
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        'Bạn không có quyền thực hiện tác vụ hàng loạt trên thực thể users (yêu cầu quyền iam:manage_users)'
      );
    }
    const bodyKey = validateBulkIdempotencyKey(dto.idempotency_key);
    const headerKey = validateBulkIdempotencyKey(idempotencyKeyHeader, 'Idempotency-Key');
    const key = bodyKey || headerKey;
    const ids = [...new Set(dto.ids.map((id) => id.trim().toLowerCase()))];
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Re-check the caller under the tenant lock: authority may change while queued.
        await lockMerchant(tx, merchantId);
        await this.rbacService.lockAndAuthorizeActor(tx, actor, ['iam:manage_users']);
        const userId = actor.userId;
        const batch = await reserveBatch(tx, { merchantId, userId }, dto, ids, key);
        const grants = await tx.user.findFirst({
          where: { id: userId, merchant_id: merchantId },
          select: { store_scopes: true, warehouse_scopes: true, role: true },
        });
        const caller = { merchantId, userId, grants };
        const meta = { correlation_id: correlationId, timestamp: new Date().toISOString() };
        if (dto.action === BulkActionType.EXPORT_CSV) {
          const exported = await exportUsers(tx, caller, ids, batch.cached);
          const data = batchResult(batch.id, dto, exported.results);
          // The stored batch keeps outcomes only; the CSV is rebuilt from current rows on replay.
          if (key && !batch.cached) await finishBatch(tx, merchantId, data);
          await auditUserExport(tx, caller, data, !!batch.cached, clientIp, correlationId);
          return { data: { ...data, csv: exported.csv }, meta };
        }
        const results = batch.cached
          ? await replayItems(tx, caller, batch.cached)
          : await this.executeItems(tx, caller, dto, ids, clientIp, correlationId);
        const data = batchResult(batch.id, dto, results);
        if (key && !batch.cached) await finishBatch(tx, merchantId, data);
        return { data, meta };
      });
    } catch (err) {
      if (err instanceof CanonicalApiException) throw err;
      throw new CanonicalApiException(
        HttpStatus.INTERNAL_SERVER_ERROR,
        'INTERNAL_ERROR',
        'Lỗi nội bộ khi xử lý tác vụ hàng loạt'
      );
    }
  }

  private async executeItems(
    tx: Prisma.TransactionClient,
    actor: BulkActor,
    dto: ValidatedBulkActionDto,
    ids: string[],
    clientIp: string,
    correlationId: string
  ) {
    const results: BulkActionItemResult[] = [];
    for (const [index, id] of ids.entries()) {
      const savepoint = `bulk_item_sp_${index}`;
      await tx.$executeRaw(Prisma.raw(`SAVEPOINT ${savepoint}`));
      try {
        results.push(
          dto.action === BulkActionType.ASSIGN_SCOPES
            ? await executeScopeItem(tx, actor, id, dto.params ?? {}, clientIp, correlationId)
            : await executeUserItem(
                tx,
                this.sessionService,
                actor,
                id,
                dto,
                clientIp,
                correlationId
              )
        );
      } catch (err) {
        await tx.$executeRaw(Prisma.raw(`ROLLBACK TO SAVEPOINT ${savepoint}`));
        await tx.$executeRaw(Prisma.raw(`RELEASE SAVEPOINT ${savepoint}`));
        results.push({
          id,
          status: BulkItemStatus.FAILED,
          error: {
            code:
              err instanceof CanonicalApiException
                ? err.code || 'INTERNAL_ERROR'
                : 'INTERNAL_ERROR',
            message:
              err instanceof CanonicalApiException
                ? err.message || 'Lỗi không xác định khi xử lý mục này'
                : 'Lỗi nội bộ khi xử lý mục này',
          },
        });
      }
    }
    return results;
  }
}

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
import { executeUserItem } from './bulk-user.executor';
import { executeScopeItem } from './bulk-scope.executor';
import { auditUserExport, exportUsers } from './bulk-export';
import {
  executeShopItem,
  isShopEntity,
  replayShopItems,
  shopGrant,
  type ShopActor,
  type ShopEntity,
} from './bulk-shop.executor';
import { auditShopExport, exportShopRows } from './bulk-shop-export';
import { requireCapability } from '../auth/capability-gate';

/** Permission each entity's bulk actions need: the same one its single-row endpoints need. */
const ENTITY_PERMISSION = new Map<string, string>([
  [BulkEntityType.USERS, 'iam:manage_users'],
  [BulkEntityType.BRANCHES, 'iam:shop_config'],
  [BulkEntityType.WAREHOUSES, 'iam:shop_config'],
]);
/** Branches and warehouses have no scope assignment (FEAT-COM-03 operator decision). */
const SHOP_ACTIONS: readonly string[] = [
  BulkActionType.ACTIVATE,
  BulkActionType.DEACTIVATE,
  BulkActionType.EXPORT_CSV,
];
type Meta = BulkActionResponse['meta'];
type Batch = Awaited<ReturnType<typeof reserveBatch>>;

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
    const permission = ENTITY_PERMISSION.get(dto.entity_type);
    if (!permission) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'UNSUPPORTED_BULK_ENTITY',
        `Loại thực thể '${dto.entity_type}' không được hỗ trợ`
      );
    }
    if (
      !Object.values(BulkActionType).includes(dto.action) ||
      (isShopEntity(dto.entity_type) && !SHOP_ACTIONS.includes(dto.action))
    ) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Tác vụ không được hỗ trợ'
      );
    }
    if (!(await this.rbacService.actorHasPermissions(actor, [permission]))) {
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        `Bạn không có quyền thực hiện tác vụ hàng loạt trên thực thể ${dto.entity_type} (yêu cầu quyền ${permission})`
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
        const { actorSnapshot } = await this.rbacService.lockAndAuthorizeActor(tx, actor, [
          permission,
        ]);
        // FEAT-ADM-06 D4: a CSV export of selected users, branches or warehouses needs DATA_EXPORT.
        if (dto.action === BulkActionType.EXPORT_CSV)
          await requireCapability(tx, merchantId, 'DATA_EXPORT', actor);
        const userId = actor.userId;
        const batch = await reserveBatch(tx, { merchantId, userId }, dto, ids, key);
        const meta = { correlation_id: correlationId, timestamp: new Date().toISOString() };
        if (isShopEntity(dto.entity_type)) {
          const entity = dto.entity_type;
          const grant = await shopGrant(tx, actorSnapshot, entity);
          const shop = { merchantId, userId, grant };
          const run = { dto, ids, batch, key, clientIp, correlationId, meta };
          return await this.runShopBatch(tx, shop, entity, run);
        }
        const grants = await tx.user.findFirst({
          where: { id: userId, merchant_id: merchantId },
          select: { store_scopes: true, warehouse_scopes: true, role: true },
        });
        const caller = { merchantId, userId, grants };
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
          : await this.executeItems(tx, ids, (id) =>
              dto.action === BulkActionType.ASSIGN_SCOPES
                ? executeScopeItem(tx, caller, id, dto.params ?? {}, clientIp, correlationId)
                : executeUserItem(tx, this.sessionService, caller, id, dto, clientIp, correlationId)
            );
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

  /**
   * Branch and warehouse batches (FEAT-COM-03 A4): the same reservation, replay and per-item
   * savepoints as users; scope is the caller's grant for the entity, read under the locks.
   */
  private async runShopBatch(
    tx: Prisma.TransactionClient,
    shop: ShopActor,
    entity: ShopEntity,
    run: {
      dto: ValidatedBulkActionDto;
      ids: string[];
      batch: Batch;
      key?: string;
      clientIp: string;
      correlationId: string;
      meta: Meta;
    }
  ): Promise<BulkActionResponse> {
    const { dto, ids, batch, key, clientIp, correlationId, meta } = run;
    if (dto.action === BulkActionType.EXPORT_CSV) {
      const exported = await exportShopRows(tx, shop, entity, ids, batch.cached);
      const data = batchResult(batch.id, dto, exported.results);
      if (key && !batch.cached) await finishBatch(tx, shop.merchantId, data);
      await auditShopExport(tx, shop, entity, data, !!batch.cached, clientIp, correlationId);
      return { data: { ...data, csv: exported.csv }, meta };
    }
    const results = batch.cached
      ? await replayShopItems(tx, shop, entity, batch.cached)
      : await this.executeItems(tx, ids, (id) =>
          executeShopItem(tx, shop, entity, id, dto.action, clientIp, correlationId)
        );
    const data = batchResult(batch.id, dto, results);
    if (key && !batch.cached) await finishBatch(tx, shop.merchantId, data);
    return { data, meta };
  }

  private async executeItems(
    tx: Prisma.TransactionClient,
    ids: string[],
    runItem: (id: string) => Promise<BulkActionItemResult>
  ) {
    const results: BulkActionItemResult[] = [];
    for (const [index, id] of ids.entries()) {
      const savepoint = `bulk_item_sp_${index}`;
      await tx.$executeRaw(Prisma.raw(`SAVEPOINT ${savepoint}`));
      try {
        results.push(await runItem(id));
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

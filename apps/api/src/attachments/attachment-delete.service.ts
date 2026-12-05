import { Inject, Injectable } from '@nestjs/common';
import type { AppConfig } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../branches/branches.service';
import { APP_CONFIG } from '../config.token';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { StorageService } from '../storage/storage.service';
import { assertLiveSession } from '../tracking/tracking-actor';
import { attachmentNotFound, ownsObject } from './attachment-read.service';
import { requireDeleteConfirmation } from './delete-confirmation';
import { attachmentId } from './read-query';
import { claimConfirmed, markPurged } from './retention-claims';
import { returnScopes, rowInScope } from './return-scope';
import { writeAttachmentAudit } from './upload-audit';
import { storageUnavailable } from './upload-request.store';

const pending = () =>
  new CanonicalApiException(409, 'ATTACHMENT_DELETE_PENDING', 'Tệp đính kèm đang được xóa.', true);
const outsideScope = () =>
  new CanonicalApiException(
    403,
    'SCOPE_FORBIDDEN',
    'Bằng chứng hàng hoàn nằm ngoài phạm vi của bạn.'
  );

@Injectable()
export class AttachmentDeleteService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'S3_BUCKET'>
  ) {}

  async remove(
    actor: ActorContext,
    rawId: string,
    body: unknown,
    ip: string,
    correlationId: string
  ) {
    const { row, claimed_at } = await inScopeSnapshot(this.db, async (tx) => {
      if (!actor.merchantId || !actor.userId)
        throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng.');
      await this.rbac.lockAndAuthorizeActor(tx, actor, []);
      await assertLiveSession(tx, actor);
      const scopes = await returnScopes(tx, this.rbac, actor, {
        readSnapshot: true,
        denial: 'Bạn không có quyền xóa bằng chứng hàng hoàn.',
      });
      const id = attachmentId(rawId);
      requireDeleteConfirmation(body);
      const row = await tx.attachment.findFirst({
        where: {
          id,
          merchant_id: actor.merchantId,
          entity_type: 'RETURN',
          status: { in: ['ACTIVE', 'PURGING'] },
        },
      });
      if (!row || !ownsObject(row, actor.merchantId, this.config.S3_BUCKET))
        throw attachmentNotFound();
      if (!rowInScope(row, scopes)) throw outsideScope();
      // Upload accepts either an ID or tracking code. Fail closed if those name different parents.
      const parents = await tx.returnRecord.findMany({
        where: {
          merchant_id: actor.merchantId,
          shipment: { merchant_id: actor.merchantId },
          OR: [
            ...(isUuid(row.entity_id) ? [{ id: row.entity_id }] : []),
            { tracking_code: row.entity_id },
          ],
        },
        select: { return_warehouse_id: true, shipment: { select: { branch_id: true } } },
        take: 2,
      });
      if (parents.length !== 1) throw attachmentNotFound();
      if (
        !rowInScope(
          {
            warehouse_id: parents[0].return_warehouse_id,
            branch_id: parents[0].shipment.branch_id,
          },
          scopes
        )
      )
        throw outsideScope();
      if (row.status === 'PURGING') throw pending();
      const [claim] = await claimConfirmed(tx, actor.merchantId, id);
      if (!claim) throw pending();
      await writeAttachmentAudit(tx, actor, row, ip, correlationId, 'ATTACHMENT_DELETE_CONFIRMED');
      return { row, claimed_at: claim.claimed_at };
    });

    // Only a committed claim can touch storage. An ambiguous outcome stays hidden for A4a recovery.
    await this.storage.deleteObject(row.storage_key).catch(() => {
      throw storageUnavailable();
    });
    await this.db.$transaction(async (tx) => {
      if ((await markPurged(tx, { id: row.id, merchant_id: actor.merchantId, claimed_at })) !== 1)
        throw pending();
      await writeAttachmentAudit(tx, actor, row, ip, correlationId, 'ATTACHMENT_DELETED');
    });
    return { id: row.id, status: 'DELETED' as const };
  }
}

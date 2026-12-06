import type { Prisma } from '@prisma/client';
import { CanonicalPermissionCode as Permission } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../branches/branches.service';
import { accountScope, loadGrants } from '../carrier-accounts/carrier-account-scope';
import { writable } from '../claim-tracking/claim-tracking-scope';
import { orderOrigin, orderScopes } from '../orders/order-scope';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { readTrackingActor } from '../tracking/tracking-actor';
import type { UploadAttachmentDto } from './attachments.dto';
import { canonicalEntityId } from './read-query';

const UPLOAD_DENIED = 'Bạn không có quyền đính kèm tệp vào bảng kê này.';

export async function statementAttachmentOrigin(
  tx: Prisma.TransactionClient,
  rbac: RbacService,
  actor: ActorContext,
  statementId: string,
  denied: string,
  missing: () => CanonicalApiException
) {
  if (!actor.merchantId) throw new CanonicalApiException(403, 'FORBIDDEN', denied);
  const merchant_id = actor.merchantId;
  const { actor: live, permissions } = await readTrackingActor(
    tx,
    rbac,
    actor,
    Permission.RECONCILIATION_IMPORT_SETTLEMENT_BANK,
    denied
  );
  const accountGrants = await loadGrants(
    tx,
    live,
    permissions,
    Permission.RECONCILIATION_IMPORT_SETTLEMENT_BANK
  );
  const statement = isUuid(statementId)
    ? await tx.carrierStatement.findFirst({
        where: {
          id: statementId,
          merchant_id,
          carrier_account: { is: { merchant_id, ...accountScope(accountGrants) } },
        },
        select: {
          branch_id: true,
          warehouse_id: true,
          carrier_account: { select: { warehouse_id: true } },
        },
      })
    : null;
  if (!statement) throw missing();

  const accountWarehouse = statement.carrier_account.warehouse_id;
  const origin = await orderOrigin(tx, merchant_id, {
    branch_id: statement.branch_id,
    warehouse_id: statement.warehouse_id ?? accountWarehouse,
  });
  const grants = await orderScopes(tx, live, permissions);
  if (
    origin.branch_id === '' ||
    origin.warehouse_id === '' ||
    (accountWarehouse && origin.warehouse_id !== accountWarehouse) ||
    !writable(grants, origin)
  ) {
    throw new CanonicalApiException(403, 'SCOPE_FORBIDDEN', denied);
  }
  return origin;
}

export async function statementUploadScope(
  tx: Prisma.TransactionClient,
  rbac: RbacService,
  actor: ActorContext,
  dto: UploadAttachmentDto
) {
  const origin = await statementAttachmentOrigin(
    tx,
    rbac,
    actor,
    canonicalEntityId(dto.entity_id),
    UPLOAD_DENIED,
    () => new CanonicalApiException(400, 'VALIDATION_ERROR', 'Không tìm thấy bảng kê hợp lệ.')
  );
  if (dto.branch_id != null || dto.warehouse_id != null) {
    const requested = await orderOrigin(tx, actor.merchantId, {
      branch_id: dto.branch_id?.trim() ?? null,
      warehouse_id: dto.warehouse_id?.trim() ?? null,
    });
    if (
      (dto.branch_id != null && requested.branch_id !== origin.branch_id) ||
      (dto.warehouse_id != null && requested.warehouse_id !== origin.warehouse_id)
    ) {
      throw new CanonicalApiException(
        400,
        'VALIDATION_ERROR',
        'Chi nhánh hoặc kho không khớp với bảng kê.'
      );
    }
  }
  return origin;
}

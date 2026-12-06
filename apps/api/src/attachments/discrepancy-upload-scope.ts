import type { Prisma } from '@prisma/client';
import { CanonicalPermissionCode as Permission } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { writable } from '../claim-tracking/claim-tracking-scope';
import { CASE_PERMISSION } from '../finding-cases/case-actor';
import { orderOrigin, orderScopes } from '../orders/order-scope';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { readTrackingActor } from '../tracking/tracking-actor';
import type { UploadAttachmentDto } from './attachments.dto';
import { canonicalEntityId } from './read-query';

const DENIED = 'Bạn không có quyền đính kèm tệp vào phát hiện này.';

function notFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy phát hiện.');
}

export async function discrepancyUploadScope(
  tx: Prisma.TransactionClient,
  rbac: RbacService,
  actor: ActorContext,
  dto: UploadAttachmentDto
) {
  if (!actor.merchantId) throw new CanonicalApiException(403, 'FORBIDDEN', DENIED);
  const merchant_id = actor.merchantId;
  const { actor: live, permissions } = await readTrackingActor(
    tx,
    rbac,
    actor,
    CASE_PERMISSION,
    DENIED
  );
  if (!permissions.has(Permission.CLAIM_VERIFY_SUBMIT)) {
    throw new CanonicalApiException(403, 'FORBIDDEN', DENIED);
  }

  const location = { warehouse_id: true, branch_id: true } as const;
  const finding = await tx.discrepancy.findFirst({
    where: { id: canonicalEntityId(dto.entity_id), merchant_id, shipment: { merchant_id } },
    select: { ...location, shipment: { select: location } },
  });
  if (!finding) return notFound();

  const [origin, shipment, grants] = await Promise.all([
    orderOrigin(tx, merchant_id, finding),
    orderOrigin(tx, merchant_id, finding.shipment),
    orderScopes(tx, live, permissions),
  ]);
  const namedLocations = origin.warehouse_id !== null || origin.branch_id !== null;
  if (
    (namedLocations ? [origin, shipment] : [shipment]).some(
      (row) => row.warehouse_id === '' || row.branch_id === '' || !writable(grants, row)
    ) ||
    (origin.warehouse_id &&
      shipment.warehouse_id &&
      origin.warehouse_id !== shipment.warehouse_id) ||
    (origin.branch_id && shipment.branch_id && origin.branch_id !== shipment.branch_id)
  ) {
    return notFound();
  }

  const scope = {
    warehouse_id: origin.warehouse_id ?? shipment.warehouse_id,
    branch_id: origin.branch_id ?? shipment.branch_id,
  };
  if (dto.branch_id != null || dto.warehouse_id != null) {
    const requested = await orderOrigin(tx, merchant_id, {
      branch_id: dto.branch_id?.trim() ?? null,
      warehouse_id: dto.warehouse_id?.trim() ?? null,
    });
    if (
      (dto.branch_id != null && requested.branch_id !== scope.branch_id) ||
      (dto.warehouse_id != null && requested.warehouse_id !== scope.warehouse_id)
    ) {
      throw new CanonicalApiException(
        400,
        'VALIDATION_ERROR',
        'Chi nhánh hoặc kho không khớp với phát hiện.'
      );
    }
  }
  return scope;
}

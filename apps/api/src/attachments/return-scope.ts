import { HttpStatus } from '@nestjs/common';
import { CanonicalPermissionCode as Permission } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import type { Prisma } from '@prisma/client';
import { isUserActiveStatus, type RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { UploadAttachmentDto } from './attachments.dto';
import { isUuid } from '../branches/branches.service';
import { effectiveScopes } from '../rbac/system-owner-scope';

export async function returnScopes(
  prisma: Prisma.TransactionClient,
  rbac: RbacService,
  actor: ActorContext,
  options: { readSnapshot?: boolean; denial?: string } = {}
) {
  const user = await prisma.user.findFirst({
    where: { merchant_id: actor.merchantId, id: actor.userId },
    select: {
      status: true,
      role: true,
      custom_role_id: true,
      warehouse_scopes: true,
      store_scopes: true,
    },
  });
  const permissions = new Set(
    actor.userId && user && isUserActiveStatus(user.status)
      ? options.readSnapshot
        ? await rbac.getActorPermissions(actor, prisma, { tenantPinned: true })
        : await rbac.getActorPermissions(actor)
      : []
  );
  if (
    !permissions.has(Permission.SHIPMENT_RECEIVE_RETURN) &&
    !permissions.has(Permission.IAM_SHOP_CONFIG)
  )
    throw new CanonicalApiException(
      HttpStatus.FORBIDDEN,
      'FORBIDDEN',
      options.denial ?? 'Bạn không có quyền tải lên bằng chứng hàng hoàn.'
    );
  return {
    permissions,
    // The system Owner is shop-wide; registration leaves their stored scopes empty.
    warehouseScopes: effectiveScopes(user, user?.warehouse_scopes),
    storeScopes: effectiveScopes(user, user?.store_scopes),
  };
}

function invalid(message: string): never {
  throw new CanonicalApiException(400, 'VALIDATION_ERROR', message);
}
function forbidden(message: string): never {
  throw new CanonicalApiException(403, 'SCOPE_FORBIDDEN', message);
}

function requestedScope(
  ref: string,
  row: { id: string; code: string } | null,
  allowed: string[],
  label: string
) {
  if (!row) invalid(`${label} '${ref}' không tồn tại hoặc không thuộc tổ chức của bạn.`);
  if (!allowed.includes('*') && !allowed.includes(row.id) && !allowed.includes(row.code))
    forbidden(`Bạn không có quyền tải tệp đính kèm lên ${label.toLowerCase()} '${ref}'.`);
  return row.id;
}

function derivedScope(
  requested: string | null,
  derived: string | null,
  allowed: string[],
  entityId: string,
  label: string
) {
  if (derived && requested && derived !== requested)
    invalid(`${label} không khớp với hồ sơ hàng hoàn '${entityId}'.`);
  const id = derived || requested;
  if (id && !allowed.includes('*') && !allowed.includes(id))
    forbidden(`Bạn không có quyền tải tệp đính kèm lên ${label.toLowerCase()} '${id}'.`);
  return id;
}

export async function resolveReturnScope(
  prisma: Prisma.TransactionClient,
  actor: ActorContext,
  dto: UploadAttachmentDto,
  scopes: Awaited<ReturnType<typeof returnScopes>>,
  // exactId: authorize only the return whose ID is entity_id (no tracking-code match), so a
  // caller that writes by ID authorizes the very row it writes (FEAT-RET-04 AC-RET-04-03).
  // COM-06 uploads keep the ID-or-tracking-code lookup.
  opts: { exactId?: boolean } = {}
) {
  const entityId = dto.entity_id.trim();
  // An empty OR matches no row, so a non-UUID exact reference is simply not found.
  const byId = isUuid(entityId) ? [{ id: entityId }] : [];
  const returnMatch = opts.exactId ? byId : [...byId, { tracking_code: entityId }];
  const where = (ref: string) => ({
    merchant_id: actor.merchantId,
    OR: [...(isUuid(ref) ? [{ id: ref }] : []), { code: ref }],
  });
  const select = { id: true, code: true };
  const warehouse = dto.warehouse_id
    ? requestedScope(
        dto.warehouse_id,
        await prisma.warehouse.findFirst({ where: where(dto.warehouse_id), select }),
        scopes.warehouseScopes,
        'Kho'
      )
    : null;
  const branch = dto.branch_id
    ? requestedScope(
        dto.branch_id,
        await prisma.branch.findFirst({ where: where(dto.branch_id), select }),
        scopes.storeScopes,
        'Chi nhánh'
      )
    : null;
  const returnRecord = await prisma.returnRecord.findFirst({
    where: {
      merchant_id: actor.merchantId,
      shipment: { merchant_id: actor.merchantId },
      OR: returnMatch,
    },
    select: { id: true, return_warehouse_id: true, shipment: { select: { branch_id: true } } },
  });
  if (!returnRecord) {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      `Hồ sơ hàng hoàn '${entityId}' không tồn tại hoặc không thuộc tổ chức của bạn.`
    );
  }
  const warehouse_id = derivedScope(
    warehouse,
    returnRecord.return_warehouse_id,
    scopes.warehouseScopes,
    entityId,
    'Kho'
  );
  const branch_id = derivedScope(
    branch,
    returnRecord.shipment.branch_id,
    scopes.storeScopes,
    entityId,
    'Chi nhánh'
  );
  if (!warehouse_id && !branch_id && !unscopedAllowed(scopes))
    forbidden(
      'Người dùng với phạm vi giới hạn phải liên kết tệp đính kèm với kho hoặc chi nhánh được cấp quyền.'
    );
  return { warehouse_id, branch_id, return_id: returnRecord.id };
}

export type ReturnScopes = Awaited<ReturnType<typeof returnScopes>>;

/** Evidence linked to neither a warehouse nor a branch needs tenant-wide reach. */
function unscopedAllowed(scopes: ReturnScopes) {
  const tenantWide =
    scopes.permissions.has(Permission.IAM_SHOP_CONFIG) ||
    scopes.permissions.has('search:tenant_wide') ||
    (scopes.storeScopes.includes('*') && scopes.warehouseScopes.includes('*'));
  return scopes.warehouseScopes.length > 0 && scopes.storeScopes.length > 0 && tenantWide;
}

const inScope = (id: string | null, allowed: string[]) =>
  !id || allowed.includes('*') || allowed.includes(id);

/** Read rule for one row: every linked location must be in the actor's current scope. */
export function rowInScope(
  row: { warehouse_id: string | null; branch_id: string | null },
  scopes: ReturnScopes
) {
  return (
    inScope(row.warehouse_id, scopes.warehouseScopes) &&
    inScope(row.branch_id, scopes.storeScopes) &&
    (Boolean(row.warehouse_id || row.branch_id) || unscopedAllowed(scopes))
  );
}

/** The same rule as a Prisma filter. An empty scope list matches no linked row. */
export function scopeFilter(scopes: ReturnScopes): Prisma.AttachmentWhereInput[] {
  const dimension = (field: 'warehouse_id' | 'branch_id', allowed: string[]) =>
    allowed.includes('*') ? [] : [{ OR: [{ [field]: null }, { [field]: { in: allowed } }] }];
  return [
    ...dimension('warehouse_id', scopes.warehouseScopes),
    ...dimension('branch_id', scopes.storeScopes),
    ...(unscopedAllowed(scopes)
      ? []
      : [{ OR: [{ warehouse_id: { not: null } }, { branch_id: { not: null } }] }]),
  ];
}

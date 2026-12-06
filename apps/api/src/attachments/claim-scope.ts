import { HttpStatus } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalPermissionCode as Permission } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../branches/branches.service';
import { writable } from '../claim-tracking/claim-tracking-scope';
import { orderOrigin, orderScopes, type OrderScopes, type ScopeGrant } from '../orders/order-scope';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isUserActiveStatus, type RbacService } from '../rbac/rbac.service';
import { assertLiveSession } from '../tracking/tracking-actor';
import type { UploadAttachmentDto } from './attachments.dto';
import { canonicalEntityId } from './read-query';

/** COM-06 / CLM-02..04 capability for claim evidence upload and scoped reads. */
export const CLAIM_UPLOAD_PERMISSION = Permission.CLAIM_VERIFY_SUBMIT;
export const CLAIM_ATTACHMENT_PERMISSION = CLAIM_UPLOAD_PERMISSION;

/** Canonical lowercase UUID matching `orderOrigin` id-before-code disambiguation. */
const CANONICAL_UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;

function invalid(message: string): never {
  throw new CanonicalApiException(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', message);
}

function forbidden(code: 'FORBIDDEN' | 'SCOPE_FORBIDDEN', message: string): never {
  throw new CanonicalApiException(HttpStatus.FORBIDDEN, code, message);
}

async function resolveRequestedLocation(
  tx: Prisma.TransactionClient,
  kind: 'warehouse' | 'branch',
  merchantId: string,
  ref: string,
  grant: ScopeGrant,
  label: string
): Promise<string> {
  const trimmed = ref.trim();
  if (!trimmed) invalid(`${label} không hợp lệ.`);
  const idMatch = isUuid(trimmed) ? trimmed.toLowerCase() : null;
  const args = {
    where: {
      merchant_id: merchantId,
      OR: [...(idMatch ? [{ id: idMatch }] : []), { code: trimmed }],
    },
    select: { id: true, code: true },
    take: 2,
  };
  const rows =
    kind === 'warehouse' ? await tx.warehouse.findMany(args) : await tx.branch.findMany(args);
  // Same disambiguation as orders/order-scope: exact UUID id match takes priority over code.
  const row =
    (idMatch ? rows.find((r) => r.id === idMatch) : undefined) ??
    rows.find((r) => r.code === trimmed);
  if (!row) invalid(`${label} '${trimmed}' không tồn tại hoặc không thuộc tổ chức của bạn.`);
  if (!grant.all && !grant.ids.includes(row.id)) {
    forbidden(
      'SCOPE_FORBIDDEN',
      `Bạn không có quyền tải tệp đính kèm lên ${label.toLowerCase()} '${trimmed}'.`
    );
  }
  return row.id;
}

function mergeClaimLocation(
  requested: string | null,
  derived: string | null,
  label: string
): string | null {
  if (derived && requested && derived !== requested) {
    invalid(`${label} không khớp với hồ sơ khiếu nại.`);
  }
  return derived ?? requested;
}

const resolvedOrRaw = (origin: string | null, raw: string | null): string | null =>
  origin && origin.length > 0 ? origin : raw;

export interface ResolvedClaimUploadScope {
  warehouse_id: string | null;
  branch_id: string | null;
  claim_id: string;
}

/**
 * FEAT-COM-06 Slice A2c1: authorize claim image upload in one RepeatableRead snapshot so session,
 * live user/role permissions, FEAT-RBAC-02 grants, claim ownership and shipment ownership agree.
 * Reuses CLM-02..04 claim scope semantics (`claim:verify_submit`, `orderScopes`, `orderOrigin`,
 * `writable` — `search:tenant_wide` never grants a write).
 */
export async function resolveClaimUploadScope(
  prisma: PrismaService,
  rbac: RbacService,
  actor: ActorContext,
  dto: UploadAttachmentDto
): Promise<ResolvedClaimUploadScope> {
  if (!actor.merchantId || !actor.userId) {
    forbidden('FORBIDDEN', 'Cần phiên làm việc của cửa hàng.');
  }
  const merchantId = actor.merchantId;

  return prisma.$transaction(
    async (tx) => {
      await assertLiveSession(tx, actor);

      const user = await tx.user.findFirst({
        where: { id: actor.userId, merchant_id: merchantId },
        select: { status: true, role: true, custom_role_id: true },
      });
      if (!user || !isUserActiveStatus(user.status) || user.role === 'PLATFORM_ADMIN') {
        forbidden('FORBIDDEN', 'Bạn không có quyền tải lên bằng chứng khiếu nại.');
      }

      const liveActor: ActorContext = {
        ...actor,
        role: user.role,
        customRoleId: user.custom_role_id ?? undefined,
      };
      const permissions = new Set(
        await rbac.getActorPermissions(liveActor, tx, { tenantPinned: true })
      );
      if (!permissions.has(CLAIM_UPLOAD_PERMISSION)) {
        forbidden('FORBIDDEN', 'Bạn không có quyền tải lên bằng chứng khiếu nại.');
      }

      const scopes = await orderScopes(tx, liveActor, permissions);
      const claimId = canonicalEntityId(dto.entity_id);
      const claim = isUuid(claimId)
        ? await tx.claim.findFirst({
            where: {
              id: claimId,
              merchant_id: merchantId,
              shipment: { merchant_id: merchantId },
            },
            select: {
              id: true,
              branch_id: true,
              warehouse_id: true,
              shipment: {
                select: {
                  id: true,
                  merchant_id: true,
                  branch_id: true,
                  warehouse_id: true,
                },
              },
            },
          })
        : null;
      if (!claim || claim.shipment.merchant_id !== merchantId) {
        invalid('Hồ sơ khiếu nại không tồn tại hoặc không thuộc tổ chức của bạn.');
      }

      const shipmentOrigin = await orderOrigin(tx, merchantId, {
        branch_id: claim.shipment.branch_id,
        warehouse_id: claim.shipment.warehouse_id,
      });
      if (!writable(scopes, shipmentOrigin)) {
        forbidden(
          'SCOPE_FORBIDDEN',
          'Bạn không có quyền tải tệp đính kèm cho hồ sơ khiếu nại ngoài phạm vi của bạn.'
        );
      }

      const claimOrigin = await orderOrigin(tx, merchantId, {
        branch_id: claim.branch_id,
        warehouse_id: claim.warehouse_id,
      });
      const claimNamed = claim.branch_id !== null || claim.warehouse_id !== null;
      if (claimNamed && !writable(scopes, claimOrigin)) {
        forbidden(
          'SCOPE_FORBIDDEN',
          'Bạn không có quyền tải tệp đính kèm cho hồ sơ khiếu nại ngoài phạm vi của bạn.'
        );
      }

      const derivedWarehouse =
        resolvedOrRaw(claimOrigin.warehouse_id, claim.warehouse_id) ??
        resolvedOrRaw(shipmentOrigin.warehouse_id, claim.shipment.warehouse_id);
      const derivedBranch =
        resolvedOrRaw(claimOrigin.branch_id, claim.branch_id) ??
        resolvedOrRaw(shipmentOrigin.branch_id, claim.shipment.branch_id);

      const requestedWarehouse = dto.warehouse_id
        ? await resolveRequestedLocation(
            tx,
            'warehouse',
            merchantId,
            dto.warehouse_id,
            scopes.warehouses,
            'Kho'
          )
        : null;
      const requestedBranch = dto.branch_id
        ? await resolveRequestedLocation(
            tx,
            'branch',
            merchantId,
            dto.branch_id,
            scopes.branches,
            'Chi nhánh'
          )
        : null;

      const warehouse_id = mergeClaimLocation(requestedWarehouse, derivedWarehouse, 'Kho');
      const branch_id = mergeClaimLocation(requestedBranch, derivedBranch, 'Chi nhánh');

      if (!warehouse_id && !branch_id && !(scopes.branches.all && scopes.warehouses.all)) {
        forbidden(
          'SCOPE_FORBIDDEN',
          'Người dùng với phạm vi giới hạn phải liên kết tệp đính kèm với kho hoặc chi nhánh được cấp quyền.'
        );
      }

      return { warehouse_id, branch_id, claim_id: claim.id.toLowerCase() };
    },
    { isolationLevel: 'RepeatableRead' }
  );
}

/** Canonical safe scope error omitting claim/shipment/location identifiers. */
export function claimScopeForbidden(): CanonicalApiException {
  return new CanonicalApiException(
    HttpStatus.FORBIDDEN,
    'SCOPE_FORBIDDEN',
    'Tệp đính kèm khiếu nại thuộc kho hoặc chi nhánh ngoài phạm vi của bạn.'
  );
}

export interface AuthorizedClaimReadActor {
  merchantId: string;
  liveActor: ActorContext;
  permissions: Set<string>;
  scopes: OrderScopes;
}

/**
 * FEAT-COM-06 Slice A2c2: verify live merchant session, active non-platform-admin shop user,
 * live tenant-pinned `claim:verify_submit`, and FEAT-RBAC-02 location scopes inside the caller's
 * RepeatableRead snapshot.
 */
export async function authorizeClaimReadActor(
  tx: Prisma.TransactionClient,
  rbac: RbacService,
  actor: ActorContext
): Promise<AuthorizedClaimReadActor> {
  if (!actor.merchantId || !actor.userId) {
    forbidden('FORBIDDEN', 'Cần phiên làm việc của cửa hàng.');
  }
  const merchantId = actor.merchantId;
  await assertLiveSession(tx, actor);

  const user = await tx.user.findFirst({
    where: { id: actor.userId, merchant_id: merchantId },
    select: { status: true, role: true, custom_role_id: true },
  });
  if (!user || !isUserActiveStatus(user.status) || user.role === 'PLATFORM_ADMIN') {
    forbidden('FORBIDDEN', 'Bạn không có quyền xem bằng chứng khiếu nại.');
  }

  const liveActor: ActorContext = {
    ...actor,
    role: user.role,
    customRoleId: user.custom_role_id ?? undefined,
  };
  const permissions = new Set(
    await rbac.getActorPermissions(liveActor, tx, { tenantPinned: true })
  );
  if (!permissions.has(CLAIM_ATTACHMENT_PERMISSION)) {
    forbidden('FORBIDDEN', 'Bạn không có quyền xem bằng chứng khiếu nại.');
  }

  const scopes = await orderScopes(tx, liveActor, permissions);
  return { merchantId, liveActor, permissions, scopes };
}

/**
 * Verifies the named canonical claim and its shipment belong to `merchantId` and lie inside the
 * actor's current location scopes (reusing CLM-04 `writable` so `search:tenant_wide` never
 * bypasses warehouse or branch grants).
 */
export async function authorizeClaimParent(
  tx: Prisma.TransactionClient,
  merchantId: string,
  scopes: OrderScopes,
  claimId: string,
  notFoundError: () => CanonicalApiException
): Promise<{ claimId: string }> {
  const claim = await tx.claim.findFirst({
    where: {
      id: claimId,
      merchant_id: merchantId,
      shipment: { merchant_id: merchantId },
    },
    select: {
      id: true,
      branch_id: true,
      warehouse_id: true,
      shipment: {
        select: {
          id: true,
          merchant_id: true,
          branch_id: true,
          warehouse_id: true,
        },
      },
    },
  });
  if (!claim || claim.shipment.merchant_id !== merchantId) {
    throw notFoundError();
  }

  const shipmentOrigin = await orderOrigin(tx, merchantId, {
    branch_id: claim.shipment.branch_id,
    warehouse_id: claim.shipment.warehouse_id,
  });
  if (!writable(scopes, shipmentOrigin)) {
    throw claimScopeForbidden();
  }

  if (claim.branch_id !== null || claim.warehouse_id !== null) {
    const claimOrigin = await orderOrigin(tx, merchantId, {
      branch_id: claim.branch_id,
      warehouse_id: claim.warehouse_id,
    });
    if (!writable(scopes, claimOrigin)) {
      throw claimScopeForbidden();
    }
  }

  return { claimId: claim.id.toLowerCase() };
}

/**
 * Single-row attachment scope check (BR-COM06-05): resolves stored warehouse/branch (id or code)
 * in `merchantId` and requires explicit location grants (`search:tenant_wide` never widens access).
 */
export async function claimAttachmentRowInScope(
  tx: Prisma.TransactionClient,
  merchantId: string,
  scopes: OrderScopes,
  row: { warehouse_id: string | null; branch_id: string | null }
): Promise<boolean> {
  if (scopes.branches.all && scopes.warehouses.all) return true;
  const origin = await orderOrigin(tx, merchantId, {
    branch_id: row.branch_id,
    warehouse_id: row.warehouse_id,
  });
  return writable(scopes, origin);
}

/**
 * Resolves the stored values (canonical UUID id or non-colliding code) that `orderOrigin` maps to
 * a granted shop row. Matches `claim-evidence-scope.ts` id-before-code disambiguation.
 */
async function grantedLocationRefs(
  tx: Prisma.TransactionClient,
  kind: 'branch' | 'warehouse',
  merchantId: string,
  grant: ScopeGrant
): Promise<string[]> {
  if (grant.ids.length === 0) return [];
  const find = (ids: string[]) => {
    const args = {
      where: { merchant_id: merchantId, id: { in: ids } },
      select: { id: true, code: true },
    };
    return kind === 'branch' ? tx.branch.findMany(args) : tx.warehouse.findMany(args);
  };
  const rows = await find(grant.ids);
  const uuidCodes = rows.map((r) => r.code).filter((code) => CANONICAL_UUID.test(code));
  const taken = new Set(uuidCodes.length ? (await find(uuidCodes)).map((r) => r.id) : []);
  const refs = rows.flatMap((r) => (taken.has(r.code) ? [r.id] : [r.id, r.code]));
  return [...new Set(refs)];
}

/**
 * SQL / Prisma equivalent of `claimAttachmentRowInScope`, applied before `count` and pagination
 * on claim attachment lists. `search:tenant_wide` never bypasses warehouse or branch grants.
 */
export async function claimAttachmentRowScopeWhere(
  tx: Prisma.TransactionClient,
  merchantId: string,
  scopes: OrderScopes
): Promise<Prisma.AttachmentWhereInput[]> {
  if (scopes.branches.all && scopes.warehouses.all) return [];

  const clauses: Prisma.AttachmentWhereInput[] = [
    { OR: [{ warehouse_id: { not: null } }, { branch_id: { not: null } }] },
  ];

  if (!scopes.branches.all) {
    const branchRefs = await grantedLocationRefs(tx, 'branch', merchantId, scopes.branches);
    clauses.push(
      branchRefs.length === 0
        ? { branch_id: null }
        : { OR: [{ branch_id: null }, { branch_id: { in: branchRefs } }] }
    );
  }

  if (!scopes.warehouses.all) {
    const warehouseRefs = await grantedLocationRefs(tx, 'warehouse', merchantId, scopes.warehouses);
    clauses.push(
      warehouseRefs.length === 0
        ? { warehouse_id: null }
        : { OR: [{ warehouse_id: null }, { warehouse_id: { in: warehouseRefs } }] }
    );
  }

  return clauses;
}

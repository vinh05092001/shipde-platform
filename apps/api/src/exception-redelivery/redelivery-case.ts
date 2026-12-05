import type { Prisma } from '@prisma/client';
import { CanonicalPermissionCode } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { orderInScope, orderOrigin, orderScopes } from '../orders/order-scope';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { caseWritable } from './redelivery-rules';

/** RBAC matrix "Cancel/redeliver" (D3). */
export const REDELIVERY_PERMISSION = CanonicalPermissionCode.SHIPMENT_CANCEL_REDELIVER;

type Tx = Prisma.TransactionClient;
export type Authorized = Awaited<ReturnType<typeof authorizeRedelivery>>;

export function notFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy ca ngoại lệ');
}

export function conflict(code: string, message: string, extra?: Record<string, unknown>): never {
  throw new CanonicalApiException(409, code, message, false, 'RELOAD_CASE', undefined, undefined, {
    ...extra,
  });
}

/** D9: a case at the PostgreSQL integer maximum cannot take version + 1; refused before any write. */
export function versionExhausted(): never {
  throw new CanonicalApiException(
    409,
    'CASE_VERSION_EXHAUSTED',
    'Ca ngoại lệ đã đạt số phiên bản tối đa, không thể yêu cầu giao lại',
    false,
    'CONTACT_SUPPORT'
  );
}

/**
 * D3: locks the actor, re-checks its session and re-reads its permissions in this snapshot. A
 * platform operator or a role without shipment:cancel_redeliver is 403 before any case read.
 */
export async function authorizeRedelivery(tx: Tx, rbac: RbacService, actor: ActorContext) {
  const { actorSnapshot, permSet } = await rbac.lockAndAuthorizeActor(tx, actor, []);
  if (actorSnapshot.role === 'PLATFORM_ADMIN' || !permSet.has(REDELIVERY_PERMISSION))
    throw new CanonicalApiException(
      403,
      'FORBIDDEN_PERMISSION_REQUIRED',
      'Bạn không có quyền yêu cầu giao lại'
    );
  return { actorSnapshot, permSet, merchant_id: actorSnapshot.merchantId };
}

/**
 * D3 case read: the case and its shipment belong to the session's shop, the caller can read it
 * (else 404, like a foreign or missing id) and may change it (else 403 SCOPE_FORBIDDEN).
 */
export async function writableCase(tx: Tx, auth: Authorized, id: string | null) {
  if (!id) notFound();
  const { merchant_id } = auth;
  const row = await tx.exceptionCase.findFirst({
    where: { id, merchant_id, shipment: { merchant_id } },
    select: {
      id: true,
      branch_id: true,
      warehouse_id: true,
      exception_type: true,
      status: true,
      version: true,
      shipment: { select: { id: true, current_status: true, carrier_account_id: true } },
    },
  });
  if (!row) notFound();
  const scopes = await orderScopes(tx, auth.actorSnapshot, auth.permSet);
  const origin = await orderOrigin(tx, merchant_id, row);
  // A case the caller cannot read does not exist for them; one they read but may not change is 403.
  if (!orderInScope(scopes, origin)) notFound();
  if (!caseWritable(scopes, origin))
    throw new CanonicalApiException(
      403,
      'SCOPE_FORBIDDEN',
      'Bạn không được yêu cầu giao lại cho kho hoặc chi nhánh này'
    );
  return row;
}

import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import {
  orderInScope,
  orderOrigin,
  type OrderOrigin,
  type OrderScopes,
} from '../orders/order-scope';
import type { StatementActor } from './carrier-statements.service';
import { UUID } from './statement-input';

type Tx = Prisma.TransactionClient;

const CHUNK = 1000;

export function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

const notFound = (): never => {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy bảng kê');
};

/** D5: a BLOCKED import is not audit input, so it is neither checked nor listed. */
export function importNotStaged(): never {
  throw new CanonicalApiException(409, 'IMPORT_NOT_STAGED', 'Bảng kê chưa đủ điều kiện kiểm tra');
}

/**
 * D1/D10: the import under the FEAT-IMP-04 carrier account rule, with the reader's role for the
 * order read rule. Foreign, missing, malformed and out-of-account-scope ids are the same 404.
 */
export async function findCodStatement(tx: Tx, actor: StatementActor, importId: string) {
  if (!UUID.test(importId)) notFound();
  const user = await tx.user.findFirst({
    where: { id: actor.userId, merchant_id: actor.merchantId },
    select: {
      role: true,
      custom_role_id: true,
      store_scopes: true,
      warehouse_scopes: true,
      carrier_account_scopes: true,
    },
  });
  if (!user || user.role === 'PLATFORM_ADMIN') return notFound();
  const { role, custom_role_id, ...grants } = user;
  const scope = accountScope({ owner: role === 'OWNER' && !custom_role_id, ...grants });
  const statement = await tx.carrierStatementImport.findFirst({
    where: {
      id: importId.toLowerCase(),
      merchant_id: actor.merchantId,
      carrier_account: { is: scope },
    },
    select: { id: true, carrier_account_id: true, status: true },
  });
  return { statement: statement ?? notFound(), role, customRoleId: custom_role_id };
}

const outOfScope = (): never => {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Bảng kê có vận đơn ngoài phạm vi của bạn');
};

/** D1: every compared shipment must be readable under the order read rule, or nothing is shown. */
export async function assertShipmentScope(
  tx: Tx,
  merchant_id: string,
  scopes: OrderScopes,
  rows: OrderOrigin[]
): Promise<void> {
  if (scopes.tenantWide) return;
  const origins = new Map(rows.map((r) => [JSON.stringify([r.branch_id, r.warehouse_id]), r]));
  for (const origin of origins.values()) {
    const resolved = await orderOrigin(tx, merchant_id, {
      branch_id: origin.branch_id,
      warehouse_id: origin.warehouse_id,
    });
    if (!orderInScope(scopes, resolved)) outOfScope();
  }
}

/**
 * D1/D10: the stored results of one import are shown (A1 replay, A2 list) only when every stored
 * shipment, on any page, passes the order read rule. A shipment removed since the check has no
 * origin left to authorize, so only a tenant-wide reader may still see its result.
 */
export async function assertStoredScope(
  tx: Tx,
  merchant_id: string,
  scopes: OrderScopes,
  shipmentIds: string[]
): Promise<void> {
  if (scopes.tenantWide) return;
  const ids = [...new Set(shipmentIds)];
  const current: OrderOrigin[] = [];
  for (const part of chunks(ids)) {
    current.push(
      ...(await tx.shipment.findMany({
        where: { merchant_id, id: { in: part } },
        select: { branch_id: true, warehouse_id: true },
      }))
    );
  }
  if (current.length !== ids.length) outOfScope();
  await assertShipmentScope(tx, merchant_id, scopes, current);
}

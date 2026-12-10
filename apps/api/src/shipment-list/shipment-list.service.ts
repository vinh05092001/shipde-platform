import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { ShipmentListResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { maskedName } from '../bulk/bulk-export';
import { listScopeWhere, storedValues } from '../orders/order-list-scope';
import { inScopeSnapshot, orderOrigins, orderScopes } from '../orders/order-scope';
import { PII_UNMASK } from '../orders/order-view';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readTrackingActor } from '../tracking/tracking-actor';
import { TRACK_PERMISSION } from '../tracking/tracking.service';
import {
  type ShipmentListQuery,
  decodeShipmentCursor,
  encodeShipmentCursor,
  parseShipmentListQuery,
} from './shipment-list-query';

/** D4: the permission of the single-shipment read (RBAC matrix "Track/view exceptions"). */
export const SHIPMENT_LIST_PERMISSION = TRACK_PERMISSION;
const DENIED = 'Bạn không có quyền xem danh sách vận đơn';

const ROW_SELECT = {
  id: true,
  tracking_code: true,
  carrier_code: true,
  current_status: true,
  order_code: true,
  cod_amount: true,
  branch_id: true,
  warehouse_id: true,
  created_at: true,
  order: { select: { recipient_name: true } },
} as const;
type Row = Prisma.ShipmentGetPayload<{ select: typeof ROW_SELECT }>;
type Item = ShipmentListResponse['data']['items'][number];

/** D3: filters as one where input. The search matches the waybill or the order code, literally. */
export function filterWhere(query: ShipmentListQuery): Prisma.ShipmentWhereInput {
  const waybill = query.q?.replace(/\s+/g, '').toUpperCase();
  return {
    ...(query.status && { current_status: query.status }),
    ...(query.carrier_code && { carrier_code: query.carrier_code }),
    ...((query.from || query.before) && {
      created_at: {
        ...(query.from && { gte: query.from }),
        ...(query.before && { lt: query.before }),
      },
    }),
    ...(query.q && {
      OR: [
        ...(waybill ? [{ tracking_code: { contains: waybill } }] : []),
        { order_code: { contains: query.q, mode: 'insensitive' as const } },
      ],
    }),
  };
}

/** D5: one row summary; the recipient name is masked unless the reader holds pii:unmask. */
export function shipmentListItem(row: Row, warehouseId: string | null, unmask: boolean): Item {
  const name = row.order.recipient_name;
  return {
    id: row.id,
    tracking_code: row.tracking_code,
    carrier_code: row.carrier_code,
    status: row.current_status,
    order_code: row.order_code,
    recipient_name: unmask ? name : maskedName(name),
    cod_amount: Number(row.cod_amount),
    warehouse_id: warehouseId || null,
    created_at: row.created_at.toISOString(),
  };
}

/**
 * FEAT-SHP-08 A1: one page of the session shop's shipments the reader may see, newest first. One
 * RepeatableRead snapshot holds the session, permission, scope rows and shipments (as the
 * single-shipment tracking read, FEAT-TRK-04 D5); scope is a query predicate applied before paging.
 */
@Injectable()
export class ShipmentListService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async list(actor: ActorContext, raw: Record<string, unknown>) {
    return inScopeSnapshot(this.db, async (tx) => {
      const auth = await readTrackingActor(tx, this.rbac, actor, SHIPMENT_LIST_PERMISSION, DENIED);
      const query = parseShipmentListQuery(raw);
      const merchant_id = auth.actor.merchantId;
      const after = decodeShipmentCursor(merchant_id, query);
      // A cursor names a row of this shop; a deleted or foreign row cannot continue a listing.
      if (
        after &&
        !(await tx.shipment.findFirst({ where: { id: after, merchant_id }, select: { id: true } }))
      )
        throw new CanonicalApiException(
          400,
          'VALIDATION_ERROR',
          'Tham số danh sách vận đơn không hợp lệ',
          false,
          undefined,
          [{ field: 'cursor', code: 'INVALID_CURSOR', message: 'Vui lòng tải lại trang đầu' }]
        );
      const empty = { items: [] as Item[], next_cursor: null, limit: query.limit };
      const scope = await listScopeWhere(
        tx,
        merchant_id,
        await orderScopes(tx, auth.actor, auth.permissions)
      );
      if (!scope) return empty;
      const warehouse = query.warehouse_id
        ? await storedValues(tx, 'warehouse', merchant_id, {
            all: false,
            ids: [query.warehouse_id],
          })
        : null;
      if (warehouse?.length === 0) return empty;
      // Prisma compares against the cursor row inside the database (microsecond created_at kept).
      // The cursor row itself is dropped by id, never by `skip`, so a row that stopped matching the
      // filters since the last page cannot make the next page skip a real row.
      const rows = await tx.shipment.findMany({
        where: {
          AND: [
            { merchant_id },
            scope,
            filterWhere(query),
            ...(warehouse ? [{ warehouse_id: { in: warehouse } }] : []),
          ],
        },
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        ...(after && { cursor: { id: after } }),
        take: query.limit + (after ? 2 : 1),
        select: ROW_SELECT,
      });
      const rest = rows.filter((row) => row.id !== after);
      const page = rest.slice(0, query.limit);
      const origins = await orderOrigins(tx, merchant_id, page);
      const unmask = auth.permissions.has(PII_UNMASK);
      const last = page[page.length - 1];
      return {
        items: page.map((row, i) => shipmentListItem(row, origins[i].warehouse_id, unmask)),
        next_cursor:
          rest.length > query.limit && last
            ? encodeShipmentCursor(merchant_id, query, last.id)
            : null,
        limit: query.limit,
      };
    });
  }
}

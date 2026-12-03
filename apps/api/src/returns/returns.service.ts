import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { inScopeSnapshot, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readTrackingActor } from '../tracking/tracking-actor';
import { expectedReturnsQuery } from './returns-input';
import { shipmentScopeWhere } from './returns-scope';
import { EXPECTED_ORDER, EXPECTED_SELECT, expectedItem, expectedWhere } from './returns-view';

/** RBAC matrix "Receive return/evidence"; no new permission and no role change (D4). */
export const RETURN_PERMISSION = 'shipment:receive_return';

/** FEAT-RET-01 A1: the expected-returns queue (SCR-RET-01 expectation), read-only. */
@Injectable()
export class ReturnsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** One RepeatableRead snapshot: session, grants, scope rows, the page and its total agree. */
  list(actor: ActorContext, query: unknown) {
    return inScopeSnapshot(this.db, (tx) => this.read(tx, actor, query));
  }

  private async read(tx: Prisma.TransactionClient, sessionActor: ActorContext, query: unknown) {
    // D4: the live session and permission are decided before the query is looked at.
    const { actor, permissions } = await readTrackingActor(
      tx,
      this.rbac,
      sessionActor,
      RETURN_PERMISSION
    );
    const q = expectedReturnsQuery(query);
    const merchant_id = actor.merchantId;
    const scope = await shipmentScopeWhere(
      tx,
      merchant_id,
      await orderScopes(tx, actor, permissions)
    );
    const where = expectedWhere(merchant_id, scope);
    const rows = await tx.shipment.findMany({
      where,
      orderBy: EXPECTED_ORDER,
      skip: (q.page - 1) * q.page_size,
      take: q.page_size,
      select: EXPECTED_SELECT,
    });
    const total = await tx.shipment.count({ where });
    return {
      items: rows.map((row) => expectedItem(row, merchant_id)),
      page: q.page,
      page_size: q.page_size,
      total,
    };
  }
}

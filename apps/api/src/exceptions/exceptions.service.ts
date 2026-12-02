import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { ExceptionWorkItem } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { inScopeSnapshot, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readWorkboxActor } from './exceptions-actor';
import { CLOSED, type WorkboxQuery } from './exceptions-input';
import { caseScopeWhere, dueState } from './exceptions-scope';
import { logFailure } from './exceptions.filter';

/** RBAC matrix "Track/view exceptions"; no new permission (D5). */
export const TRACK_PERMISSION = 'shipment:track_exceptions';

const SELECT = {
  id: true,
  shipment_id: true,
  tracking_code: true,
  exception_type: true,
  status: true,
  assigned_to: true,
  warehouse_id: true,
  branch_id: true,
  deadline_at: true,
  priority_score: true,
  created_at: true,
  shipment: { select: { carrier_code: true, current_status: true, cod_amount: true } },
} satisfies Prisma.ExceptionCaseSelect;

type CaseRow = Prisma.ExceptionCaseGetPayload<{ select: typeof SELECT }>;

function toItem(row: CaseRow, now: Date): ExceptionWorkItem {
  return {
    id: row.id,
    shipment_id: row.shipment_id,
    tracking_code: row.tracking_code,
    carrier_code: row.shipment.carrier_code,
    shipment_status: row.shipment.current_status,
    exception_type: row.exception_type,
    status: row.status,
    // Integer VND; BigInt is never sent as JSON, and a shipment COD fits a safe integer.
    cod_amount: Number(row.shipment.cod_amount),
    assigned_to: row.assigned_to,
    warehouse_id: row.warehouse_id,
    branch_id: row.branch_id,
    priority_score: row.priority_score,
    deadline_at: row.deadline_at.toISOString(),
    due_state: dueState(row.deadline_at, now),
    created_at: row.created_at.toISOString(),
  };
}

/** FEAT-EXC-02 A1: the prioritized exception workbox (SCR-EXC-01 list), read-only. */
@Injectable()
export class ExceptionsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async list(actor: ActorContext, q: WorkboxQuery, correlationId: string) {
    try {
      // One RepeatableRead snapshot: session, grants, scope rows, cases and the clock agree.
      return await inScopeSnapshot(this.db, (tx) => this.read(tx, actor, q));
    } catch (err) {
      if (err instanceof CanonicalApiException) throw err;
      logFailure(correlationId, err);
      throw new CanonicalApiException(
        503,
        'SERVICE_UNAVAILABLE',
        'Chưa tải được hộp việc ngoại lệ',
        true
      );
    }
  }

  private async read(tx: Prisma.TransactionClient, sessionActor: ActorContext, q: WorkboxQuery) {
    const { actor, permissions } = await readWorkboxActor(
      tx,
      this.rbac,
      sessionActor,
      TRACK_PERMISSION
    );
    const merchant_id = actor.merchantId;
    const scope = await caseScopeWhere(tx, merchant_id, await orderScopes(tx, actor, permissions));
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const rows = await tx.exceptionCase.findMany({
      where: {
        AND: [
          // The joined shipment must be this shop's too, whatever the stored foreign key says.
          { merchant_id, shipment: { merchant_id } },
          scope,
          q.status ? { status: q.status } : { status: { notIn: [...CLOSED] } },
          q.type ? { exception_type: q.type } : {},
        ],
      },
      // D2: earliest deadline first (overdue at the top), then higher COD, then older cases.
      orderBy: [
        { deadline_at: 'asc' },
        { shipment: { cod_amount: 'desc' } },
        { created_at: 'asc' },
        { id: 'asc' },
      ],
      skip: (q.page - 1) * q.page_size,
      take: q.page_size,
      select: SELECT,
    });
    return { items: rows.map((row) => toItem(row, now)), evaluated_at: now.toISOString() };
  }
}

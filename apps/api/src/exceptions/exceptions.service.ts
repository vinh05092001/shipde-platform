import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { ExceptionWorkItem } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readWorkboxActor } from './exceptions-actor';
import { attemptsWhere, failedAttemptCounts, shipmentsWithAttempts } from './exceptions-attempts';
import { filterWhere } from './exceptions-filters';
import { CLOSED, type WorkboxQuery } from './exceptions-input';
import { caseScopeWhere, codVnd, dueState, grantedRefs } from './exceptions-scope';
import { workboxFailure } from './exceptions.filter';

/** RBAC matrix "Track/view exceptions"; no new permission (D5). */
export const TRACK_PERMISSION = 'shipment:track_exceptions';

const SELECT = {
  id: true,
  shipment_id: true,
  tracking_code: true,
  exception_type: true,
  status: true,
  assigned_to: true,
  version: true,
  warehouse_id: true,
  branch_id: true,
  deadline_at: true,
  priority_score: true,
  created_at: true,
  shipment: { select: { carrier_code: true, current_status: true, cod_amount: true } },
} satisfies Prisma.ExceptionCaseSelect;

type CaseRow = Prisma.ExceptionCaseGetPayload<{ select: typeof SELECT }>;

function toItem(row: CaseRow, now: Date, attempts: Map<string, number>): ExceptionWorkItem {
  return {
    id: row.id,
    shipment_id: row.shipment_id,
    tracking_code: row.tracking_code,
    carrier_code: row.shipment.carrier_code,
    shipment_status: row.shipment.current_status,
    exception_type: row.exception_type,
    status: row.status,
    cod_amount: codVnd(row.shipment.cod_amount),
    assigned_to: row.assigned_to,
    warehouse_id: row.warehouse_id,
    branch_id: row.branch_id,
    priority_score: row.priority_score,
    deadline_at: row.deadline_at.toISOString(),
    due_state: dueState(row.deadline_at, now),
    failed_attempts: attempts.get(row.shipment_id) ?? 0,
    created_at: row.created_at.toISOString(),
  };
}

/** FEAT-EXC-02 A1 + A2: the prioritized exception workbox (SCR-EXC-01 list), read-only. */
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
      throw workboxFailure(correlationId, err);
    }
  }

  async get(actor: ActorContext, id: string, correlationId: string) {
    try {
      return await inScopeSnapshot(this.db, async (tx) => {
        const { merchant_id, visible, now } = await this.readContext(tx, actor);
        if (!isUuid(id))
          throw new CanonicalApiException(400, 'VALIDATION_ERROR', 'Mã ca ngoại lệ không hợp lệ');
        const row = await tx.exceptionCase.findFirst({ where: { id, ...visible }, select: SELECT });
        if (!row)
          throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy ca ngoại lệ');
        const counts = await failedAttemptCounts(tx, merchant_id, [row.shipment_id]);
        return {
          item: toItem(row, now, counts),
          version: row.version,
          evaluated_at: now.toISOString(),
        };
      });
    } catch (err) {
      throw workboxFailure(correlationId, err);
    }
  }

  private async readContext(tx: Prisma.TransactionClient, sessionActor: ActorContext) {
    const { actor, permissions } = await readWorkboxActor(
      tx,
      this.rbac,
      sessionActor,
      TRACK_PERMISSION
    );
    const merchant_id = actor.merchantId;
    const scope = await caseScopeWhere(tx, merchant_id, await orderScopes(tx, actor, permissions));
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    // The joined shipment must belong to this shop too.
    return { merchant_id, visible: { merchant_id, shipment: { merchant_id }, AND: [scope] }, now };
  }

  private async read(tx: Prisma.TransactionClient, sessionActor: ActorContext, q: WorkboxQuery) {
    const { merchant_id, visible, now } = await this.readContext(tx, sessionActor);
    // D12: the warehouse filter resolves like a one-row grant (row id, or its unshadowed code).
    const warehouse = q.warehouse_id
      ? await grantedRefs(tx, 'warehouse', merchant_id, { all: false, ids: [q.warehouse_id] })
      : null;
    const attempts = await attemptsWhere(q.min_attempts, q.max_attempts, (n) =>
      shipmentsWithAttempts(tx, merchant_id, n)
    );
    const rows = await tx.exceptionCase.findMany({
      where: {
        AND: [
          visible,
          q.status ? { status: q.status } : { status: { notIn: [...CLOSED] } },
          q.type ? { exception_type: q.type } : {},
          ...filterWhere(q, now, warehouse),
          ...attempts,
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
    const counts = await failedAttemptCounts(
      tx,
      merchant_id,
      rows.map((row) => row.shipment_id)
    );
    return {
      items: rows.map((row) => toItem(row, now, counts)),
      case_versions: Object.fromEntries(rows.map((row) => [row.id, row.version])),
      evaluated_at: now.toISOString(),
    };
  }
}

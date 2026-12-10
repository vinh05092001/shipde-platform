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
import { assignableUsers, assigneeNames } from './exceptions-people';
import { attemptsWhere, failedAttemptCounts, shipmentsWithAttempts } from './exceptions-attempts';
import { dueWhere, filterWhere } from './exceptions-filters';
import {
  CLOSED,
  STATUS_GROUPS,
  type StatusGroup,
  type SummaryQuery,
  type WorkboxQuery,
} from './exceptions-input';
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

type Where = Prisma.ExceptionCaseWhereInput;
type CaseRow = Prisma.ExceptionCaseGetPayload<{ select: typeof SELECT }>;

/** D3 and D20: the state rule of the list — one state, a tab group, or the open default. */
export function stateWhere(q: WorkboxQuery): Where {
  if (q.status) return { status: q.status };
  const states = STATUS_GROUPS[q.status_group ?? 'NEEDS_ACTION'];
  return states === null ? { status: { notIn: [...CLOSED] } } : { status: { in: [...states] } };
}

/** D22: per tab group, the cases of these per-state counts; NEEDS_ACTION is every open state. */
export function groupCounts(byState: Map<string, number>): Record<StatusGroup, number> {
  const sum = (states: readonly string[]) => states.reduce((n, s) => n + (byState.get(s) ?? 0), 0);
  const all = sum([...byState.keys()]);
  return {
    NEEDS_ACTION: all - sum(CLOSED),
    WAITING_REATTEMPT: sum(STATUS_GROUPS.WAITING_REATTEMPT),
    RESCUED: sum(STATUS_GROUPS.RESCUED),
    RETURNS: sum(STATUS_GROUPS.RETURNS),
    ALL: all,
  };
}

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

  /** D22: counts for the cards and tabs, in the list's tenant, permission and scope snapshot. */
  async summary(actor: ActorContext, q: SummaryQuery, correlationId: string) {
    try {
      return await inScopeSnapshot(this.db, (tx) => this.count(tx, actor, q));
    } catch (err) {
      throw workboxFailure(correlationId, err);
    }
  }

  /** D27: the shop's people who may own a case, for the owner filter; same live actor check. */
  async assignees(actor: ActorContext, correlationId: string) {
    try {
      return await inScopeSnapshot(this.db, async (tx) => {
        const { merchant_id } = await this.readContext(tx, actor);
        return assignableUsers(tx, this.rbac, merchant_id, TRACK_PERMISSION);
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

  /**
   * The list's conditions without the state rule: tenant, D4 scope, type and the D12/D21 filters.
   * The list and the summary share it, so a count never covers a case the list would not show.
   */
  private async scopedWhere(
    tx: Prisma.TransactionClient,
    sessionActor: ActorContext,
    q: SummaryQuery
  ) {
    const { merchant_id, visible, now } = await this.readContext(tx, sessionActor);
    // D12: the warehouse filter resolves like a one-row grant (row id, or its unshadowed code).
    const warehouse = q.warehouse_id
      ? await grantedRefs(tx, 'warehouse', merchant_id, { all: false, ids: [q.warehouse_id] })
      : null;
    const attempts = await attemptsWhere(q.min_attempts, q.max_attempts, (n) =>
      shipmentsWithAttempts(tx, merchant_id, n)
    );
    const where: Where[] = [
      visible,
      q.type ? { exception_type: q.type } : {},
      ...filterWhere(q, now, warehouse),
      ...attempts,
    ];
    return { merchant_id, now, where };
  }

  private async count(tx: Prisma.TransactionClient, sessionActor: ActorContext, q: SummaryQuery) {
    const { merchant_id, now, where } = await this.scopedWhere(tx, sessionActor, q);
    const byState = await tx.exceptionCase.groupBy({
      by: ['status'],
      where: { AND: where },
      _count: { _all: true },
      orderBy: { status: 'asc' },
    });
    const open: Where = { AND: [...where, { status: { notIn: [...CLOSED] } }] };
    const due = async (state: 'OVERDUE' | 'DUE_SOON' | 'ON_TRACK') =>
      tx.exceptionCase.count({ where: { AND: [open, dueWhere(state, now) ?? {}] } });
    // COD at stake once per shipment, even when one shipment has several open cases.
    const cod = await tx.shipment.aggregate({
      where: { merchant_id, exceptions: { some: open } },
      _sum: { cod_amount: true },
    });
    return {
      status_groups: groupCounts(new Map(byState.map((row) => [row.status, row._count._all]))),
      due_states: {
        OVERDUE: await due('OVERDUE'),
        DUE_SOON: await due('DUE_SOON'),
        ON_TRACK: await due('ON_TRACK'),
      },
      unassigned: await tx.exceptionCase.count({ where: { AND: [open, { assigned_to: null }] } }),
      open_cod_total: codVnd(cod._sum.cod_amount ?? 0n),
      evaluated_at: now.toISOString(),
    };
  }

  private async read(tx: Prisma.TransactionClient, sessionActor: ActorContext, q: WorkboxQuery) {
    const { merchant_id, now, where } = await this.scopedWhere(tx, sessionActor, q);
    const rows = await tx.exceptionCase.findMany({
      where: { AND: [...where, stateWhere(q)] },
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
      assignee_names: await assigneeNames(
        tx,
        merchant_id,
        rows.map((row) => row.assigned_to)
      ),
      items: rows.map((row) => toItem(row, now, counts)),
      case_versions: Object.fromEntries(rows.map((row) => [row.id, row.version])),
      evaluated_at: now.toISOString(),
    };
  }
}

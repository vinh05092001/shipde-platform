import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { BillableEventsRecordResult } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { orderInScope, orderOrigin, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { INACTIVITY_DAYS } from '../session/session.service';
import { billableCandidates, billingSummary } from './billable-plan';

/** RBAC matrix "Run/review audit": billing follows the audit conclusion (D2). */
export const BILLING_PERMISSION = 'reconciliation:run_review_audit';
/** D3: a statement whose audit is concluded. DRAFT is still open. */
const CONCLUSIVE = ['RECONCILED', 'CLOSED'];

function notFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy bảng kê của hãng');
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Every SessionGuard rule (ACTIVE, not revoked, absolute expiry and the inactivity limit), re-read
 * after lockAndAuthorizeActor has locked the session row: the session can end after the guard ran.
 */
export async function assertLiveSession(tx: Prisma.TransactionClient, actor: BillingActor) {
  const now = new Date();
  const live =
    actor.sessionId &&
    (await tx.deviceSession.findFirst({
      where: {
        id: actor.sessionId,
        user_id: actor.userId,
        merchant_id: actor.merchantId,
        status: 'ACTIVE',
        is_revoked: false,
        revoked_at: null,
        expires_at: { gt: now },
        last_active_at: { gt: new Date(now.getTime() - INACTIVITY_DAYS * DAY_MS) },
      },
      select: { id: true },
    }));
  if (!live)
    throw new CanonicalApiException(
      401,
      'SESSION_INVALID',
      'Phiên đăng nhập đã hết hạn hoặc không hợp lệ',
      false,
      'LOGIN'
    );
}

/** The session actor with its tenant resolved; platform sessions without a shop never get here. */
export type BillingActor = ActorContext & { merchantId: string; userId: string };

/** FEAT-BIL-01 A1: billable events from a concluded carrier statement audit. */
@Injectable()
export class BillingService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * D5: READ COMMITTED. The actor rows are locked and re-read (session, status, role, grants), then
   * the statement row is locked, so two runs on one statement serialize. Two statements naming the
   * same waybill race only on the unique key: ON CONFLICT DO NOTHING waits for the other insert and
   * skips it once committed, which READ COMMITTED allows without a serialization failure.
   */
  async record(actor: BillingActor, statementId: string, correlationId: string) {
    return this.db.$transaction((tx) => this.run(tx, actor, statementId, correlationId));
  }

  private async run(
    tx: Prisma.TransactionClient,
    sessionActor: BillingActor,
    statementId: string,
    correlationId: string
  ): Promise<BillableEventsRecordResult> {
    const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, sessionActor, []);
    await assertLiveSession(tx, sessionActor);
    if (actorSnapshot.role === 'PLATFORM_ADMIN' || !permSet.has(BILLING_PERMISSION))
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền ghi nhận phí sử dụng');
    const merchant_id = sessionActor.merchantId;
    if (!isUuid(statementId)) notFound();
    const id = statementId.toLowerCase();
    await tx.$queryRaw`SELECT id FROM carrier_statements WHERE id = ${id}::uuid AND merchant_id = ${merchant_id}::uuid FOR UPDATE`;
    const statement = await tx.carrierStatement.findFirst({
      where: { id, merchant_id },
      select: {
        id: true,
        status: true,
        carrier_account_id: true,
        branch_id: true,
        warehouse_id: true,
      },
    });
    if (!statement) notFound();
    // D7: the merged order write rule on the statement's own branch and warehouse; tenant-wide
    // search never grants a write. Out of scope looks the same as missing.
    const live = {
      ...sessionActor,
      role: actorSnapshot.role,
      customRoleId: actorSnapshot.customRoleId,
    };
    const scopes = await orderScopes(tx, live, permSet);
    const owner = live.role === 'OWNER' && !live.customRoleId;
    const origin = await orderOrigin(tx, merchant_id, statement);
    if (!owner && !orderInScope({ ...scopes, tenantWide: false }, origin)) notFound();
    if (!CONCLUSIVE.includes(statement.status))
      throw new CanonicalApiException(409, 'CONFLICT', 'Bảng kê chưa đối soát xong, chưa tính phí');

    const statementRowsWhere: Prisma.StatementRowWhereInput = {
      statement_id: id,
      statement: { merchant_id },
    };
    const rows = await tx.statementRow.findMany({
      where: {
        ...statementRowsWhere,
        match_status: 'MATCHED_EXACT',
        matched_shipment_id: { not: null },
      },
      select: { id: true, line_number: true, matched_shipment_id: true },
    });
    const shipments = await tx.shipment.findMany({
      where: {
        id: { in: [...new Set(rows.map((r) => r.matched_shipment_id as string))] },
        merchant_id,
        carrier_account_id: statement.carrier_account_id,
      },
      select: { id: true, tracking_code: true },
    });
    const exact = rows.map((r) => ({ ...r, matched_shipment_id: r.matched_shipment_id as string }));
    const { candidates, billableRows } = billableCandidates(exact, shipments);
    const carrier_account_id = statement.carrier_account_id;
    // D4: the unique (shop, account, waybill) key is the idempotency record; a waybill already billed
    // from any statement (rerun, revision, carry-forward) is skipped, never billed again.
    // PostgreSQL now() is fixed at BEGIN. Stamp the whole write after acquiring the actor and
    // statement locks so a command that waited across a billing cutoff uses the new period/price.
    const [{ recorded_at }] = await tx.$queryRaw<[{ recorded_at: Date }]>`
      SELECT clock_timestamp() AS recorded_at
    `;
    const { count: recorded } = await tx.billableEvent.createMany({
      data: candidates.map((c) => ({
        ...c,
        merchant_id,
        carrier_account_id,
        statement_id: id,
        recorded_by: sessionActor.userId,
        recorded_at,
      })),
      skipDuplicates: true,
    });
    const events = await tx.billableEvent.findMany({
      where: { merchant_id, carrier_account_id, waybill: { in: candidates.map((c) => c.waybill) } },
      select: { waybill: true, statement_id: true },
    });
    const total = await tx.statementRow.count({ where: statementRowsWhere });
    const summary = billingSummary(
      id,
      candidates,
      new Map(events.map((e) => [e.waybill, e.statement_id])),
      total,
      billableRows,
      recorded
    );
    if (recorded > 0)
      await tx.auditLog.create({
        data: {
          merchant_id,
          user_id: sessionActor.userId,
          actor: sessionActor.userId,
          action: 'BILLABLE_EVENTS_RECORDED',
          entity_type: 'CarrierStatement',
          entity_id: id,
          // Counts only; a client correlation id is kept only in the server's own UUID form.
          new_value: {
            recorded,
            billed_waybills: summary.billed_waybills,
            ...(isUuid(correlationId) && { correlation_id: correlationId.toLowerCase() }),
          },
        },
      });
    return summary;
  }
}

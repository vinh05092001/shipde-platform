import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type ReturnIssueCase as CaseRow } from '@prisma/client';
import { CanonicalPermissionCode as Permission, type ReturnIssueCase } from '@shipde/contracts';
import { resolveReturnScope, returnScopes } from '../attachments/return-scope';
import { auditCorrelationId, auditCorrelationReason } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { evidenceScopeWhere } from './return-issue-evidence';
import { parseIssueType, returnNotFound, type ReturnIssueType } from './return-issue-input';

const RETURN_PERMISSIONS: readonly string[] = [
  Permission.SHIPMENT_RECEIVE_RETURN,
  Permission.IAM_SHOP_CONFIG,
];

/** The discrepancy type every return issue case opens (D3); amount stays 0 until a claim. */
export const RETURN_DISCREPANCY_TYPE = 'R1_RETURN_GOODS' as const;

type ScopeProbe = Parameters<typeof resolveReturnScope>[2];
export interface OpenedIssueCase {
  created: boolean;
  data: ReturnIssueCase;
}

function conflict(code: string, message: string, retryable = false): CanonicalApiException {
  return new CanonicalApiException(409, code, message, retryable);
}

export function formatIssueCase(row: CaseRow): ReturnIssueCase {
  return {
    id: row.id,
    return_id: row.return_record_id,
    discrepancy_id: row.discrepancy_id,
    issue_type: row.issue_type as ReturnIssueType,
    waybill: row.waybill,
    evidence_attachment_ids: [...row.evidence_attachment_ids],
    opened_by: row.opened_by,
    opened_at: row.opened_at.toISOString(),
  };
}

/**
 * FEAT-RET-06 A1: open a return issue case for missing, wrong or damaged goods. The case snapshots
 * the return's stored evidence and opens one discrepancy that later reconciliation and claim work
 * can pick up. One case per return and issue type: a repeat returns the stored case (D4).
 */
@Injectable()
export class ReturnIssueService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async open(
    actor: ActorContext,
    returnId: string,
    body: unknown,
    correlationId: string
  ): Promise<OpenedIssueCase> {
    // Order (D5): permission 403, unknown return 404, scope 403, then the body 400.
    const scopes = await returnScopes(this.prisma, this.rbac, actor);
    if (!isUuid(returnId)) throw returnNotFound();
    const found = await this.prisma.returnRecord.findFirst({
      where: { id: returnId, merchant_id: actor.merchantId },
      select: { id: true },
    });
    if (!found) throw returnNotFound();
    // exactId: authorize the very row addressed by the path, never a return whose tracking code
    // happens to equal this UUID (D5, D6).
    const probe = { entity_id: found.id } as ScopeProbe;
    await resolveReturnScope(this.prisma, actor, probe, scopes, { exactId: true });
    const issueType = parseIssueType(body);
    try {
      return await this.prisma.$transaction(
        (tx) => this.openInTx(tx, actor, found.id, issueType, correlationId),
        { isolationLevel: 'ReadCommitted' }
      );
    } catch (err) {
      // The return row lock serializes opens; the unique key is only a backstop (D4).
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')
        throw conflict('ISSUE_CASE_CONFLICT', 'Sự cố đang được ghi nhận, vui lòng thử lại.', true);
      throw err;
    }
  }

  /**
   * READ COMMITTED: `lockAndAuthorizeActor` locks the session user, role and grants FOR UPDATE and
   * so reads grants committed while it waited; the return row lock then serializes every open on
   * the same return, so the existing-case read sees any case committed before it (D4, D6).
   */
  private async openInTx(
    tx: Prisma.TransactionClient,
    actor: ActorContext,
    returnId: string,
    issueType: ReturnIssueType,
    correlationId: string
  ): Promise<OpenedIssueCase> {
    const merchantId = actor.merchantId;
    const { permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
    if (!RETURN_PERMISSIONS.some((code) => permSet.has(code)))
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền ghi sự cố hàng hoàn.');
    const user = await tx.user.findFirst({
      where: { id: actor.userId, merchant_id: merchantId },
      select: { warehouse_scopes: true, store_scopes: true },
    });
    const warehouseScopes = user?.warehouse_scopes ?? [];
    const storeScopes = user?.store_scopes ?? [];
    await resolveReturnScope(
      tx as unknown as PrismaService,
      actor,
      { entity_id: returnId } as ScopeProbe,
      { permissions: permSet, warehouseScopes, storeScopes },
      { exactId: true }
    );
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM return_records
      WHERE id = ${returnId}::uuid AND merchant_id = ${merchantId}::uuid
      FOR UPDATE`;
    if (!locked.length) throw returnNotFound();
    const existing = await tx.returnIssueCase.findFirst({
      where: { merchant_id: merchantId, return_record_id: returnId, issue_type: issueType },
    });
    if (existing) {
      // BR-COM06-05 on replay too: the stored snapshot may hold evidence the replaying actor
      // cannot see (opened by a wider grant), so it passes the same per-attachment filter.
      const data = formatIssueCase(existing);
      data.evidence_attachment_ids = await this.visibleEvidence(
        tx,
        merchantId,
        data.evidence_attachment_ids,
        warehouseScopes,
        storeScopes
      );
      return { created: false, data };
    }

    const record = await tx.returnRecord.findFirst({
      where: { id: returnId, merchant_id: merchantId, shipment: { merchant_id: merchantId } },
      select: {
        tracking_code: true,
        received_at: true,
        shipment_id: true,
        return_warehouse_id: true,
        shipment: { select: { branch_id: true, warehouse_id: true } },
      },
    });
    if (!record) throw returnNotFound();
    if (!record.received_at)
      throw conflict('RETURN_NOT_RECEIVED', 'Hàng hoàn chưa được nhận tại kho.');
    const waybill = record.tracking_code;
    if (!waybill.trim()) throw conflict('WAYBILL_MISSING', 'Hồ sơ hàng hoàn chưa có mã vận đơn.');
    // An upload names its return by ID or waybill (resolveReturnScope). A reference that another
    // return of the shop also answers to (its waybill equals this ID, or its ID or waybill equals
    // this waybill) may hold that return's evidence, so it is never used (D3: own evidence only).
    const others = await tx.returnRecord.findMany({
      where: {
        merchant_id: merchantId,
        id: { not: returnId },
        OR: [
          { tracking_code: { equals: returnId, mode: 'insensitive' } },
          { tracking_code: waybill },
          ...(isUuid(waybill) ? [{ id: waybill.toLowerCase() }] : []),
        ],
      },
      select: { id: true, tracking_code: true },
    });
    const refs: Prisma.AttachmentWhereInput[] = [];
    if (!others.some((r) => r.tracking_code.toLowerCase() === returnId.toLowerCase()))
      refs.push({ entity_id: { equals: returnId, mode: 'insensitive' } });
    if (!others.some((r) => r.tracking_code === waybill || r.id === waybill.toLowerCase()))
      refs.push({ entity_id: waybill });
    const evidence = await tx.attachment.findMany({
      where: {
        merchant_id: merchantId,
        entity_type: 'RETURN',
        status: 'ACTIVE',
        deleted_at: null,
        OR: refs,
        // BR-COM06-05: only attachments inside the actor's own warehouse and branch grants.
        AND: await evidenceScopeWhere(tx, merchantId, warehouseScopes, storeScopes),
      },
      select: { id: true },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
    });
    if (!evidence.length)
      throw conflict('EVIDENCE_REQUIRED', 'Cần chụp bằng chứng hàng hoàn trước khi mở sự cố.');
    const evidenceIds = evidence.map((row) => row.id);

    const discrepancy = await tx.discrepancy.create({
      data: {
        merchant_id: merchantId,
        branch_id: record.shipment.branch_id,
        warehouse_id: record.return_warehouse_id ?? record.shipment.warehouse_id,
        shipment_id: record.shipment_id,
        tracking_code: waybill,
        type: RETURN_DISCREPANCY_TYPE,
        amount: 0n,
        status: 'OPEN',
        evidence_files: evidenceIds,
      },
      select: { id: true },
    });
    const row = await tx.returnIssueCase.create({
      data: {
        merchant_id: merchantId,
        return_record_id: returnId,
        discrepancy_id: discrepancy.id,
        issue_type: issueType,
        waybill,
        evidence_attachment_ids: evidenceIds,
        opened_by: actor.userId as string,
      },
    });
    await tx.auditLog.create({
      data: {
        merchant_id: merchantId,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'RETURN_ISSUE_OPENED',
        entity_type: 'RETURN',
        entity_id: returnId,
        new_value: {
          case_id: row.id,
          discrepancy_id: discrepancy.id,
          issue_type: issueType,
          evidence_count: evidenceIds.length,
          correlation_id: auditCorrelationId(correlationId),
        },
        reason: auditCorrelationReason(correlationId) ?? `Opened return issue case ${row.id}`,
      },
    });
    return { created: true, data: formatIssueCase(row) };
  }

  /** The stored evidence ids, in stored order, that pass the actor's per-attachment scope. */
  private async visibleEvidence(
    tx: Prisma.TransactionClient,
    merchantId: string,
    ids: string[],
    warehouseScopes: string[],
    storeScopes: string[]
  ): Promise<string[]> {
    const scope = await evidenceScopeWhere(tx, merchantId, warehouseScopes, storeScopes);
    if (!scope.length || !ids.length) return ids;
    const rows = await tx.attachment.findMany({
      where: { merchant_id: merchantId, entity_type: 'RETURN', id: { in: ids }, AND: scope },
      select: { id: true },
    });
    const visible = new Set(rows.map((row) => row.id));
    return ids.filter((id) => visible.has(id));
  }
}

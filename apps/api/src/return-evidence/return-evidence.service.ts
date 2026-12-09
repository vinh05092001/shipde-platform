import { Inject, Injectable } from '@nestjs/common';
import type { Attachment, Prisma, ReturnDirectEvidence as EvidenceRow } from '@prisma/client';
import type { AppConfig } from '@shipde/config';
import {
  CanonicalPermissionCode as Permission,
  type ReturnDirectEvidence,
} from '@shipde/contracts';
import { AttachmentsService } from '../attachments/attachments.service';
import { resolveReturnScope, returnScopes } from '../attachments/return-scope';
import { auditCorrelationId, auditCorrelationReason } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';
import { APP_CONFIG } from '../config.token';
// Strict (no trimming): the exact path value checked here is the value every query uses.
import { isUuid } from '../orders/order-input';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { EVIDENCE_MIME_TYPE, evidenceUpload, returnNotFound } from './return-evidence-input';
import { effectiveScopes } from '../rbac/system-owner-scope';

const RETURN_PERMISSIONS: readonly string[] = [
  Permission.SHIPMENT_RECEIVE_RETURN,
  Permission.IAM_SHOP_CONFIG,
];

function scopeChanged(): CanonicalApiException {
  return new CanonicalApiException(403, 'SCOPE_FORBIDDEN', 'Phạm vi hồ sơ hàng hoàn đã thay đổi.');
}

/** BIGINT bytes to a JSON number; out of the safe range is a defect, never a rounded size. */
function safeSize(size: bigint): number {
  if (size < 0n || size > BigInt(Number.MAX_SAFE_INTEGER))
    throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Dữ liệu bằng chứng không hợp lệ.');
  return Number(size);
}

export function formatEvidence(row: EvidenceRow): ReturnDirectEvidence {
  return {
    id: row.id,
    return_id: row.return_record_id,
    attachment_id: row.attachment_id,
    waybill: row.waybill,
    actor_user_id: row.actor_user_id,
    server_captured_at: row.server_captured_at.toISOString(),
    checksum_sha256: row.checksum_sha256,
    file_size: safeSize(row.file_size),
    mime_type: EVIDENCE_MIME_TYPE,
  };
}

/**
 * FEAT-RET-04 A1: capture one original PNG as direct evidence of a return. The bytes go through
 * the COM-06 upload (private object, server SHA-256, idempotency, rollback); the evidence row
 * and its audit commit in the same transaction as the attachment (D1, D3).
 */
@Injectable()
export class ReturnEvidenceService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(AttachmentsService) private readonly attachments: AttachmentsService,
    @Inject(APP_CONFIG) private readonly config: AppConfig
  ) {}

  async capture(
    actor: ActorContext,
    returnId: string,
    body: unknown,
    ipAddress: string,
    correlationId: string,
    key?: string
  ): Promise<ReturnDirectEvidence> {
    // Order (D4): permission 403, unknown return 404, scope 403, then the body 400.
    const scopes = await returnScopes(this.prisma, this.rbac, actor);
    if (!isUuid(returnId)) throw returnNotFound();
    const found = await this.prisma.returnRecord.findFirst({
      where: { id: returnId, merchant_id: actor.merchantId },
      select: { id: true },
    });
    if (!found) throw returnNotFound();
    const probe = { entity_id: returnId } as Parameters<typeof resolveReturnScope>[2];
    await resolveReturnScope(this.prisma, actor, probe, scopes, { exactId: true });
    const { dto, buffer } = evidenceUpload(returnId, body, this.config.MAX_ATTACHMENT_SIZE_BYTES);

    let captured: EvidenceRow | undefined;
    const link = async (tx: Prisma.TransactionClient, created: Attachment) => {
      captured = await this.link(tx, actor, dto, created, correlationId);
    };
    // AC-RET-04-06: every row this capture persists (the COM-06 upload reservation and audit
    // included) keeps the correlation id only when it is a UUID; '' is stored as null there.
    const attachment = await this.attachments.uploadAttachment(
      actor,
      dto,
      buffer,
      ipAddress,
      auditCorrelationId(correlationId) ?? '',
      key,
      link,
      { exactId: true }
    );
    if (captured) return formatEvidence(captured);
    // A keyed replay: the stored attachment must be this endpoint's evidence for this return.
    const replayed = await this.prisma.returnDirectEvidence.findFirst({
      where: {
        merchant_id: actor.merchantId,
        attachment_id: attachment.id,
        return_record_id: returnId,
      },
    });
    if (!replayed)
      throw new CanonicalApiException(
        409,
        'IDEMPOTENCY_CONFLICT',
        'Idempotency-Key đã được dùng cho yêu cầu khác.'
      );
    return formatEvidence(replayed);
  }

  /**
   * Inside the commit transaction (READ COMMITTED): re-authorize under the locked actor, user,
   * role and grant rows, re-derive the scope the attachment was stored under, then snapshot the
   * waybill and write the evidence and its audit (D3).
   */
  private async link(
    tx: Prisma.TransactionClient,
    actor: ActorContext,
    dto: Parameters<typeof resolveReturnScope>[2],
    created: Attachment,
    correlationId: string
  ): Promise<EvidenceRow> {
    const { permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
    if (!RETURN_PERMISSIONS.some((code) => permSet.has(code)))
      throw new CanonicalApiException(
        403,
        'FORBIDDEN',
        'Bạn không có quyền ghi bằng chứng hàng hoàn.'
      );
    const user = await tx.user.findFirst({
      where: { id: actor.userId, merchant_id: actor.merchantId },
      select: { role: true, custom_role_id: true, warehouse_scopes: true, store_scopes: true },
    });
    const scope = await resolveReturnScope(
      tx as unknown as PrismaService,
      actor,
      dto,
      {
        permissions: permSet,
        warehouseScopes: effectiveScopes(user, user?.warehouse_scopes),
        storeScopes: effectiveScopes(user, user?.store_scopes),
      },
      { exactId: true }
    );
    if (scope.warehouse_id !== created.warehouse_id || scope.branch_id !== created.branch_id)
      throw scopeChanged();
    const record = await tx.returnRecord.findFirst({
      // The exact return the scope check authorized: never a tracking-code collision (P1 r3).
      where: { id: scope.return_id, merchant_id: actor.merchantId },
      select: { id: true, tracking_code: true },
    });
    if (!record) throw returnNotFound();
    if (!record.tracking_code.trim())
      throw new CanonicalApiException(
        409,
        'WAYBILL_MISSING',
        'Hồ sơ hàng hoàn chưa có mã vận đơn.'
      );
    const evidence = await tx.returnDirectEvidence.create({
      data: {
        merchant_id: actor.merchantId,
        return_record_id: record.id,
        attachment_id: created.id,
        waybill: record.tracking_code,
        actor_user_id: actor.userId as string,
        checksum_sha256: created.checksum_sha256,
        file_size: created.file_size,
        mime_type: EVIDENCE_MIME_TYPE,
      },
    });
    await tx.auditLog.create({
      data: {
        merchant_id: actor.merchantId,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'RETURN_EVIDENCE_CAPTURED',
        entity_type: 'RETURN',
        entity_id: record.id,
        new_value: {
          evidence_id: evidence.id,
          attachment_id: created.id,
          checksum_sha256: created.checksum_sha256,
          file_size: safeSize(created.file_size),
          correlation_id: auditCorrelationId(correlationId),
        },
        reason: auditCorrelationReason(correlationId) ?? `Captured return evidence ${evidence.id}`,
      },
    });
    return evidence;
  }
}

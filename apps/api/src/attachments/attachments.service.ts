import { Injectable, Inject, HttpStatus } from '@nestjs/common';
import { isStatementXlsx, STATEMENT_XLSX_MIME } from './statement-xlsx';
import { createHash, randomUUID } from 'node:crypto';
import type { Attachment, Prisma } from '@prisma/client';
import { type AppConfig, formatStructuredLog } from '@shipde/config';
import type { FormattedAttachment } from '@shipde/contracts';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { CanonicalApiException } from '../auth/auth.service';
import { APP_CONFIG } from '../config.token';
import {
  type UploadAttachmentDto,
  normalizeUploadEntityType,
  sanitizeFileName,
  getFileExtension,
} from './attachments.dto';
import { maskAttachmentAuditObject, writeAttachmentAudit } from './upload-audit';
import { returnScopes, resolveReturnScope } from './return-scope';
import { resolveClaimUploadScope, resolveClaimUploadScopeInTx } from './claim-scope';
import { formatAttachment } from './upload-result';
import { canonicalEntityId } from './read-query';
import { discrepancyUploadScope } from './discrepancy-upload-scope';
import { statementUploadScope } from './statement-upload-scope';
import {
  requestIdentity,
  existingReceipt,
  reserveUpload,
  saveReceipt,
  recordFailure,
  claimRollback,
  uploadFailed,
  storageUnavailable,
} from './upload-request.store';
import { UPLOAD_PUT_DEADLINE_MS } from './retention-claims';
import { inspectPdf, RETURN_PDF_MIME } from './pdf-content';

@Injectable()
export class AttachmentsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(RbacService) private readonly rbacService: RbacService
  ) {}

  async uploadAttachment(
    actor: ActorContext,
    dto: UploadAttachmentDto,
    buffer: Buffer,
    ipAddress: string,
    correlationId: string,
    key?: string,
    // Runs inside the commit transaction, so a caller's linked rows commit or roll back with it.
    link?: (tx: Prisma.TransactionClient, created: Attachment) => Promise<void>,
    // exactId: resolve the return by ID only (direct evidence capture); COM-06 callers keep the
    // ID-or-tracking-code lookup.
    opts: { exactId?: boolean } = {}
  ): Promise<FormattedAttachment> {
    const entityType = normalizeUploadEntityType(dto.entity_type);
    if (!entityType) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Dữ liệu tải tệp không hợp lệ.',
        false,
        undefined,
        [
          {
            field: 'entity_type',
            code: 'INVALID_ENTITY_TYPE',
            message:
              'Chỉ chấp nhận bằng chứng hàng hoàn, khiếu nại, bảng kê hoặc phát hiện đối soát.',
          },
        ]
      );
    }

    const resolveScopedEvidence =
      entityType === 'STATEMENT' ? statementUploadScope : discrepancyUploadScope;
    let identity: ReturnType<typeof requestIdentity>;
    let cached: FormattedAttachment | undefined;
    let scope: { warehouse_id: string | null; branch_id: string | null };

    if (entityType === 'RETURN') {
      const scopes = await returnScopes(this.prisma, this.rbacService, actor);
      identity = requestIdentity(dto, key);
      cached = await existingReceipt(this.prisma, actor.merchantId, identity);
      scope = await resolveReturnScope(this.prisma, actor, dto, scopes, {
        exactId: opts.exactId === true,
      });
    } else {
      scope =
        entityType === 'CLAIM'
          ? await resolveClaimUploadScope(this.prisma, this.rbacService, actor, dto)
          : await this.prisma.$transaction(
              (tx) => resolveScopedEvidence(tx, this.rbacService, actor, dto),
              { isolationLevel: 'RepeatableRead' }
            );
      identity = requestIdentity(dto, key);
      cached = await existingReceipt(this.prisma, actor.merchantId, identity);
    }

    const authorizeReplay = (replayed: FormattedAttachment) => {
      if (replayed.entity_type !== entityType) {
        throw new CanonicalApiException(
          HttpStatus.CONFLICT,
          'IDEMPOTENCY_CONFLICT',
          'Idempotency-Key đã được dùng cho yêu cầu khác.'
        );
      }
      if (replayed.warehouse_id !== scope.warehouse_id || replayed.branch_id !== scope.branch_id)
        throw new CanonicalApiException(403, 'SCOPE_FORBIDDEN', 'Phạm vi bằng chứng đã thay đổi.');
      return replayed;
    };
    if (cached) return authorizeReplay(cached);
    const computedSha256 = createHash('sha256').update(buffer).digest('hex');

    if (dto.checksum_sha256 && dto.checksum_sha256.trim().toLowerCase() !== computedSha256) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'CHECKSUM_MISMATCH',
        `Mã kiểm tra SHA-256 không khớp. Nhận được: ${dto.checksum_sha256.trim().toLowerCase()}, Tính toán: ${computedSha256}.`,
        false,
        'Kiểm tra lại tệp tin gốc và mã SHA-256 trước khi tải lại.'
      );
    }

    if (dto.mime_type.trim().toLowerCase() === RETURN_PDF_MIME) {
      const problem = entityType === 'RETURN' ? await inspectPdf(buffer) : 'PDF_UNINSPECTABLE';
      if (problem) {
        const message =
          problem === 'PDF_ACTIVE_CONTENT'
            ? 'Tệp PDF chứa nội dung tương tác hoặc tài nguyên ngoài.'
            : 'Không thể kiểm tra an toàn tệp PDF này.';
        throw new CanonicalApiException(
          HttpStatus.BAD_REQUEST,
          'INVALID_FILE_TYPE',
          message,
          false,
          'Xuất lại tệp PDF tĩnh và thử tải lại.',
          [{ field: 'content_base64', code: problem, message }]
        );
      }
    }

    if (
      dto.mime_type.trim().toLowerCase() === STATEMENT_XLSX_MIME &&
      (entityType !== 'STATEMENT' || !(await isStatementXlsx(buffer)))
    ) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'INVALID_FILE_TYPE',
        'Tệp XLSX bảng kê không hợp lệ.',
        false,
        undefined,
        [
          {
            field: 'content_base64',
            code: 'CORRUPTED_OR_INVALID_CONTENT',
            message: 'Nội dung tệp không khớp định dạng XLSX được hỗ trợ.',
          },
        ]
      );
    }

    const attachmentId = randomUUID();
    const sanitizedName = sanitizeFileName(dto.file_name);
    // Opaque object name (checksum prefix + extension only): user-controlled
    // filenames must never appear in storage keys, S3 metadata or audit values.
    const opaqueName = `${computedSha256.slice(0, 16)}${getFileExtension(dto.file_name)}`;
    const storageKey = `merchants/${actor.merchantId}/attachments/${attachmentId}/${opaqueName}`;
    const storageBucket = this.config.S3_BUCKET;

    const intent = await reserveUpload(
      this.prisma,
      {
        merchant_id: actor.merchantId,
        storage_key: storageKey,
        storage_bucket: storageBucket,
        reason: 'UPLOAD_ROLLBACK',
        status: 'PENDING',
        correlation_id: correlationId?.slice(0, 128) || null,
      },
      identity
    ).catch((err) => {
      if (err instanceof CanonicalApiException) throw err;
      throw new CanonicalApiException(
        500,
        'UPLOAD_FAILED',
        'Không thể khởi tạo phiên lưu trữ tệp đính kèm. Vui lòng thử lại.',
        true
      );
    });
    if ('cached' in intent) return authorizeReplay(intent.cached);
    try {
      await this.storage.putObject(
        storageKey,
        buffer,
        dto.mime_type.trim().toLowerCase(),
        undefined,
        UPLOAD_PUT_DEADLINE_MS
      );
    } catch {
      await recordFailure(
        this.prisma,
        actor.merchantId,
        intent.id,
        'ORPHANED',
        'STORAGE_UNAVAILABLE'
      ).catch(() => {});
      throw storageUnavailable();
    }

    const retentionDays = dto.retention_days ?? this.config.ATTACHMENT_DEFAULT_RETENTION_DAYS;
    const expiresAt = new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000);

    try {
      return await this.prisma.$transaction(async (tx) => {
        if (entityType === 'STATEMENT' || entityType === 'DISCREPANCY') {
          await this.rbacService.lockAndAuthorizeActor(tx, actor, []);
          const current = await resolveScopedEvidence(tx, this.rbacService, actor, dto);
          if (
            current.warehouse_id !== scope.warehouse_id ||
            current.branch_id !== scope.branch_id
          ) {
            throw new CanonicalApiException(
              403,
              'SCOPE_FORBIDDEN',
              'Phạm vi bằng chứng đã thay đổi.'
            );
          }
        } else if (entityType === 'RETURN') {
          const currentScopes = await returnScopes(tx, this.rbacService, actor);
          const current = await resolveReturnScope(tx, actor, dto, currentScopes, {
            exactId: opts.exactId === true,
          });
          if (
            current.warehouse_id !== scope.warehouse_id ||
            current.branch_id !== scope.branch_id
          ) {
            throw new CanonicalApiException(
              403,
              'SCOPE_FORBIDDEN',
              'Phạm vi bằng chứng đã thay đổi.'
            );
          }
        } else if (entityType === 'CLAIM') {
          const current = await resolveClaimUploadScopeInTx(tx, this.rbacService, actor, dto);
          if (
            current.warehouse_id !== scope.warehouse_id ||
            current.branch_id !== scope.branch_id
          ) {
            throw new CanonicalApiException(
              403,
              'SCOPE_FORBIDDEN',
              'Phạm vi bằng chứng đã thay đổi.'
            );
          }
        }
        const created = await tx.attachment.create({
          data: {
            id: attachmentId,
            merchant_id: actor.merchantId,
            file_name: sanitizedName,
            file_size: BigInt(buffer.length),
            mime_type: dto.mime_type.trim().toLowerCase(),
            checksum_sha256: computedSha256,
            storage_key: storageKey,
            storage_bucket: storageBucket,
            entity_type: entityType,
            entity_id: canonicalEntityId(dto.entity_id),
            // Explicit columns only: scope results also carry return_id/claim_id, not Attachment fields.
            warehouse_id: scope.warehouse_id,
            branch_id: scope.branch_id,
            uploaded_by: actor.userId || 'system',
            status: 'ACTIVE',
            retention_days: retentionDays,
            expires_at: expiresAt,
            metadata: {
              ...(dto.metadata ? maskAttachmentAuditObject(dto.metadata) : {}),

              scan_status: 'HEURISTIC_PASSED',
              scan_clearance: false,
              scanned_at: new Date().toISOString(),
              scanner: 'shipde-content-gate',
              scan_note: 'Heuristic content gate passed; awaiting trusted antivirus clearance.',
            } as Prisma.InputJsonObject,
          },
        });

        await writeAttachmentAudit(tx, actor, created, ipAddress, correlationId);
        if (link) await link(tx, created);

        const finalized = await tx.attachmentOrphanCleanup.updateMany({
          where: { id: intent.id, merchant_id: actor.merchantId, status: 'PENDING' },
          data: { status: 'DONE' },
        });
        if (finalized.count === 0) {
          throw new CanonicalApiException(
            HttpStatus.CONFLICT,
            'UPLOAD_EXPIRED',
            'Phiên tải lên đã hết hạn và đang được thu hồi dọn dẹp. Vui lòng tải lại tệp tin.',
            true
          );
        }

        const result = formatAttachment(created);
        if (identity) await saveReceipt(tx, actor.merchantId, intent.id, result);
        return result;
      });
    } catch (err) {
      if (err instanceof CanonicalApiException && err.code === 'UPLOAD_EXPIRED') {
        // The reconciler closed this intent, and the rollback undid the attachment, so nothing
        // tracks the bytes this request wrote: delete them here (D-A4.4).
        await this.storage.deleteObject(storageKey).catch(() =>
          console.error(
            formatStructuredLog({
              level: 'error',
              service: 'api',
              message: 'Expired upload left its object; the reconciler cannot see it',
              metadata: { code: 'STORAGE_DELETE_ERROR', intent_id: intent.id },
            })
          )
        );
        throw err;
      }
      // Never delete bytes the commit may already own; a keyed caller gets its stored result.
      if (!(await claimRollback(this.prisma, actor.merchantId, intent.id))) {
        const committed = await existingReceipt(this.prisma, actor.merchantId, identity);
        if (committed) return authorizeReplay(committed);
        throw uploadFailed();
      }
      const status = await this.storage.deleteObject(storageKey).then(
        () => 'DONE',
        () => 'ORPHANED'
      );
      await recordFailure(this.prisma, actor.merchantId, intent.id, status, 'UPLOAD_FAILED').catch(
        () => {}
      );
      if (err instanceof CanonicalApiException) throw err;
      throw uploadFailed();
    }
  }
}

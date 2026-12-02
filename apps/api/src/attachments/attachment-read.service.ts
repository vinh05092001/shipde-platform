import { Injectable, Inject, HttpStatus } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Attachment, Prisma } from '@prisma/client';
import type { FormattedAttachment } from '@shipde/contracts';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../branches/branches.service';
import { returnScopes, rowInScope, scopeFilter } from './return-scope';
import { attachmentId, type AttachmentListQuery } from './read-query';
import { writeAttachmentAudit } from './upload-audit';
import { formatAttachment } from './upload-result';

// Content that passed the A1 heuristic gate or a later trusted scan. Anything else
// (quarantined, infected, unknown) stays unreadable until A4 adds clearance handling.
const readableScans = new Set(['HEURISTIC_PASSED', 'CLEAN']);

const fail = (status: number, code: string, message: string, retryable = false) =>
  new CanonicalApiException(status, code, message, retryable);

@Injectable()
export class AttachmentReadService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(RbacService) private readonly rbacService: RbacService
  ) {}

  private scopes(actor: ActorContext) {
    return returnScopes(
      this.prisma,
      this.rbacService,
      actor,
      'Bạn không có quyền xem bằng chứng hàng hoàn.'
    );
  }

  async list(
    actor: ActorContext,
    query: AttachmentListQuery
  ): Promise<{ data: FormattedAttachment[]; total: number }> {
    const scopes = await this.scopes(actor);
    const where: Prisma.AttachmentWhereInput = {
      merchant_id: actor.merchantId,
      entity_type: 'RETURN',
      status: 'ACTIVE',
      ...(query.entity_id && { entity_id: { in: await this.returnRefs(actor, query.entity_id) } }),
      AND: scopeFilter(scopes),
    };
    const [total, rows] = await Promise.all([
      this.prisma.attachment.count({ where }),
      this.prisma.attachment.findMany({
        where,
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.page_size,
        take: query.page_size,
      }),
    ]);
    return { data: rows.map(formatAttachment), total };
  }

  async get(actor: ActorContext, id: string): Promise<FormattedAttachment> {
    return formatAttachment(await this.authorized(actor, id));
  }

  /** Reads private bytes, verifies the stored SHA-256 and audits the access before release. */
  async download(actor: ActorContext, id: string, ipAddress: string, correlationId: string) {
    const row = await this.authorized(actor, id);
    const scan = (row.metadata as Record<string, unknown> | null)?.scan_status;
    if (typeof scan !== 'string' || !readableScans.has(scan))
      throw fail(
        HttpStatus.CONFLICT,
        'ATTACHMENT_NOT_CLEARED',
        'Tệp đính kèm chưa được xác nhận an toàn nên chưa thể tải xuống.'
      );
    const bytes = await this.storage
      .getObject(row.storage_key, Number(row.file_size), row.storage_bucket)
      .catch(() => {
        throw fail(
          HttpStatus.SERVICE_UNAVAILABLE,
          'STORAGE_UNAVAILABLE',
          'Không thể đọc tệp từ hệ thống lưu trữ. Vui lòng thử lại sau.',
          true
        );
      });
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== row.checksum_sha256)
      throw fail(
        HttpStatus.INTERNAL_SERVER_ERROR,
        'ATTACHMENT_INTEGRITY_FAILED',
        'Nội dung tệp đính kèm bị thiếu hoặc không khớp mã SHA-256 đã lưu.'
      );
    await writeAttachmentAudit(
      this.prisma,
      actor,
      row,
      ipAddress,
      correlationId,
      'ATTACHMENT_ACCESSED'
    );
    return { attachment: formatAttachment(row), bytes };
  }

  private async authorized(actor: ActorContext, id: string): Promise<Attachment> {
    attachmentId(id);
    const scopes = await this.scopes(actor);
    const row = await this.prisma.attachment.findFirst({
      where: { id, merchant_id: actor.merchantId, entity_type: 'RETURN', status: 'ACTIVE' },
    });
    if (!row)
      throw fail(HttpStatus.NOT_FOUND, 'ATTACHMENT_NOT_FOUND', 'Không tìm thấy tệp đính kèm.');
    if (!rowInScope(row, scopes))
      throw fail(
        HttpStatus.FORBIDDEN,
        'SCOPE_FORBIDDEN',
        'Tệp đính kèm thuộc kho hoặc chi nhánh ngoài phạm vi của bạn.'
      );
    return row;
  }

  /** A1 stores the return reference as submitted: its UUID or its tracking code. */
  private async returnRefs(actor: ActorContext, ref: string) {
    const record = await this.prisma.returnRecord.findFirst({
      where: {
        merchant_id: actor.merchantId,
        OR: [...(isUuid(ref) ? [{ id: ref }] : []), { tracking_code: ref }],
      },
      select: { id: true, tracking_code: true },
    });
    return [...new Set([ref, ...(record ? [record.id, record.tracking_code] : [])])];
  }
}

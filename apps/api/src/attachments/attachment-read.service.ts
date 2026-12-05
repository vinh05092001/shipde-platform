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
import type { AppConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { assertLiveSession } from '../tracking/tracking-actor';
import { contentDisposition } from './attachments.dto';
import { returnScopes, rowInScope, scopeFilter, type ReturnScopes } from './return-scope';
import { attachmentId, type AttachmentListQuery } from './read-query';
import { writeAttachmentAudit } from './upload-audit';
import { formatAttachment } from './upload-result';

// Content that passed the A1 heuristic gate or a later trusted scan. Anything else
// (quarantined, infected, unknown) stays unreadable until A4 adds clearance handling.
const readableScans = new Set(['HEURISTIC_PASSED', 'CLEAN']);

/** A1 writes `merchants/<merchant>/attachments/<id>/<opaque name>` into the configured bucket. */
export function ownsObject(row: Attachment, merchantId: string, bucket: string) {
  const prefix = `merchants/${merchantId}/attachments/${row.id}/`;
  const name = row.storage_key.startsWith(prefix) ? row.storage_key.slice(prefix.length) : '';
  return (
    row.storage_bucket === bucket &&
    name.length > 0 &&
    name !== '.' &&
    name !== '..' &&
    !/[\\/]/.test(name)
  );
}

const fail = (status: number, code: string, message: string, retryable = false) =>
  new CanonicalApiException(status, code, message, retryable);
export const attachmentNotFound = () =>
  fail(HttpStatus.NOT_FOUND, 'ATTACHMENT_NOT_FOUND', 'Không tìm thấy tệp đính kèm.');

@Injectable()
export class AttachmentReadService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(RbacService) private readonly rbacService: RbacService,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'S3_BUCKET'>
  ) {}

  /**
   * One RepeatableRead snapshot for the actor's permissions, scopes and the rows they filter,
   * so a concurrent role or scope change cannot pair one side from before it with one after.
   * Read-only: no FOR UPDATE locks.
   */
  private snapshot<T>(
    actor: ActorContext,
    read: (tx: Prisma.TransactionClient, scopes: ReturnScopes) => Promise<T>
  ): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        if (!actor.merchantId || !actor.userId)
          throw fail(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng.');
        await assertLiveSession(tx, actor);
        const denial = 'Bạn không có quyền xem bằng chứng hàng hoàn.';
        return read(
          tx,
          await returnScopes(tx, this.rbacService, actor, { readSnapshot: true, denial })
        );
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  async list(
    actor: ActorContext,
    query: AttachmentListQuery
  ): Promise<{ data: FormattedAttachment[]; total: number }> {
    return this.snapshot(actor, async (tx, scopes) => {
      const where: Prisma.AttachmentWhereInput = {
        merchant_id: actor.merchantId,
        entity_type: 'RETURN',
        status: 'ACTIVE',
        AND: [
          ...scopeFilter(scopes),
          ...(query.entity_id ? [await this.entityFilter(tx, actor, query.entity_id)] : []),
        ],
      };
      // Sequential: one interactive transaction runs one query at a time.
      const total = await tx.attachment.count({ where });
      const rows = await tx.attachment.findMany({
        where,
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.page_size,
        take: query.page_size,
      });
      return { data: rows.map(formatAttachment), total };
    });
  }

  async get(actor: ActorContext, id: string): Promise<FormattedAttachment> {
    return formatAttachment(await this.authorized(actor, id));
  }

  /** Reads private bytes, verifies the stored SHA-256 and audits the access before release. */
  async download(actor: ActorContext, id: string, ipAddress: string, correlationId: string) {
    const row = await this.authorized(actor, id);
    // A row whose object lies outside this tenant's A1 prefix or bucket is never read.
    if (!ownsObject(row, actor.merchantId, this.config.S3_BUCKET)) throw attachmentNotFound();
    const scan = (row.metadata as Record<string, unknown> | null)?.scan_status;
    if (typeof scan !== 'string' || !readableScans.has(scan))
      throw fail(
        HttpStatus.CONFLICT,
        'ATTACHMENT_NOT_CLEARED',
        'Tệp đính kèm chưa được xác nhận an toàn nên chưa thể tải xuống.'
      );
    const bytes = await this.storage
      .readPrivateObject(row.storage_key, Number(row.file_size))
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
    // Built (and validated) before the audit, so a header failure releases and records nothing.
    const disposition = contentDisposition(row.file_name);
    await writeAttachmentAudit(
      this.prisma,
      actor,
      row,
      ipAddress,
      correlationId,
      'ATTACHMENT_ACCESSED'
    );
    return { attachment: formatAttachment(row), bytes, disposition };
  }

  /** Storage I/O and the access audit stay outside the read snapshot. */
  private async authorized(actor: ActorContext, rawId: string): Promise<Attachment> {
    const id = attachmentId(rawId);
    return this.snapshot(actor, async (tx, scopes) => {
      const row = await tx.attachment.findFirst({
        where: { id, merchant_id: actor.merchantId, entity_type: 'RETURN', status: 'ACTIVE' },
      });
      if (!row) throw attachmentNotFound();
      if (!rowInScope(row, scopes))
        throw fail(
          HttpStatus.FORBIDDEN,
          'SCOPE_FORBIDDEN',
          'Tệp đính kèm thuộc kho hoặc chi nhánh ngoài phạm vi của bạn.'
        );
      return row;
    });
  }

  /**
   * A1 stores the return reference as its UUID or its tracking code. Earlier rows may keep a
   * UUID in the submitted letter case, so UUID references compare case-insensitively.
   */
  private async entityFilter(
    tx: Prisma.TransactionClient,
    actor: ActorContext,
    ref: string
  ): Promise<Prisma.AttachmentWhereInput> {
    const refs = await this.returnRefs(tx, actor, ref);
    const uuids = refs.filter(isUuid).map((r) => r.toLowerCase());
    const codes = refs.filter((r) => !isUuid(r));
    return {
      OR: [
        ...(codes.length ? [{ entity_id: { in: codes } }] : []),
        ...(uuids.length ? [{ entity_id: { in: uuids, mode: 'insensitive' as const } }] : []),
      ],
    };
  }

  private async returnRefs(tx: Prisma.TransactionClient, actor: ActorContext, ref: string) {
    const record = await tx.returnRecord.findFirst({
      where: {
        merchant_id: actor.merchantId,
        shipment: { merchant_id: actor.merchantId },
        OR: [...(isUuid(ref) ? [{ id: ref }] : []), { tracking_code: ref }],
      },
      select: { id: true, tracking_code: true },
    });
    return [...new Set([ref, ...(record ? [record.id, record.tracking_code] : [])])];
  }
}

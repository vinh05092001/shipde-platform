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
import {
  authorizeClaimParent,
  authorizeClaimReadActor,
  claimAttachmentRowInScope,
  claimAttachmentRowScopeWhere,
  claimScopeForbidden,
} from './claim-scope';
import { returnScopes, rowInScope, scopeFilter, type ReturnScopes } from './return-scope';
import {
  attachmentId,
  claimIdParam,
  findingIdParam,
  parentAttachmentListQuery,
  statementIdParam,
  type AttachmentListQuery,
} from './read-query';
import { authorizeDiscrepancyActor, resolveDiscrepancyOrigin } from './discrepancy-upload-scope';
import { statementAttachmentOrigin } from './statement-upload-scope';
import { writeAttachmentAudit } from './upload-audit';
import { formatAttachment } from './upload-result';

// Content that passed the A1 heuristic gate or a later trusted scan. Anything else
// (quarantined, infected, unknown) stays unreadable until A4 adds clearance handling.
const readableScans = new Set(['HEURISTIC_PASSED', 'CLEAN']);

function assertDownloadCleared(metadata: Prisma.JsonValue) {
  const scan = (metadata as Record<string, unknown> | null)?.scan_status;
  if (typeof scan !== 'string' || !readableScans.has(scan))
    throw fail(
      HttpStatus.CONFLICT,
      'ATTACHMENT_NOT_CLEARED',
      'Tệp đính kèm chưa được xác nhận an toàn nên chưa thể tải xuống.'
    );
}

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
export const claimNotFound = () =>
  fail(HttpStatus.NOT_FOUND, 'RESOURCE_NOT_FOUND', 'Không tìm thấy hồ sơ khiếu nại.');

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
    return this.releaseDownload(actor, row, ipAddress, correlationId);
  }

  /**
   * FEAT-COM-06 Slice A2c2: list active CLAIM attachments for one canonical claim UUID.
   * Authorizes live session, live tenant-pinned `claim:verify_submit`, parent claim + shipment
   * scope, and filters scoped active rows in SQL before count and pagination in one snapshot.
   */
  async listClaimAttachments(
    actor: ActorContext,
    rawClaimId: string,
    rawQuery: Record<string, unknown>
  ): Promise<{ data: FormattedAttachment[]; total: number; page: number; page_size: number }> {
    return this.prisma.$transaction(
      async (tx) => {
        const { merchantId, scopes } = await authorizeClaimReadActor(tx, this.rbacService, actor);
        const claimId = claimIdParam(rawClaimId);
        const query = parentAttachmentListQuery(rawQuery);
        const parent = await authorizeClaimParent(tx, merchantId, scopes, claimId, claimNotFound);
        const rowScope = await claimAttachmentRowScopeWhere(tx, merchantId, scopes);
        const where: Prisma.AttachmentWhereInput = {
          merchant_id: merchantId,
          entity_type: 'CLAIM',
          entity_id: parent.claimId,
          status: 'ACTIVE',
          deleted_at: null,
          ...(rowScope.length ? { AND: rowScope } : {}),
        };
        const total = await tx.attachment.count({ where });
        const rows = await tx.attachment.findMany({
          where,
          orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
          skip: (query.page - 1) * query.page_size,
          take: query.page_size,
        });
        return {
          data: rows.map(formatAttachment),
          total,
          page: query.page,
          page_size: query.page_size,
        };
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  /** FEAT-COM-06 Slice A2c2: metadata read for one active scoped CLAIM attachment. */
  async getClaimAttachment(
    actor: ActorContext,
    rawClaimId: string,
    rawId: string
  ): Promise<FormattedAttachment> {
    return formatAttachment(await this.authorizedClaimAttachment(actor, rawClaimId, rawId));
  }

  /**
   * FEAT-COM-06 Slice A2c2: audited binary download for one active scoped CLAIM attachment,
   * reusing the verified storage owner, clearance, bounded read, SHA-256 and audit path.
   */
  async downloadClaimAttachment(
    actor: ActorContext,
    rawClaimId: string,
    rawId: string,
    ipAddress: string,
    correlationId: string
  ) {
    const row = await this.authorizedClaimAttachment(actor, rawClaimId, rawId);
    return this.releaseDownload(actor, row, ipAddress, correlationId);
  }

  async listStatementAttachments(
    actor: ActorContext,
    rawStatementId: string,
    rawQuery: Record<string, unknown>
  ) {
    const query = parentAttachmentListQuery(rawQuery);
    const missing = () =>
      fail(HttpStatus.NOT_FOUND, 'RESOURCE_NOT_FOUND', 'Không tìm thấy bảng kê.');
    return this.statementSnapshot(actor, rawStatementId, missing, async (tx, where) => {
      const total = await tx.attachment.count({ where });
      const rows = await tx.attachment.findMany({
        where,
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.page_size,
        take: query.page_size,
      });
      return { data: rows.map(formatAttachment), total, ...query };
    });
  }

  async getStatementAttachment(actor: ActorContext, rawStatementId: string, rawId: string) {
    return formatAttachment(await this.authorizedStatementAttachment(actor, rawStatementId, rawId));
  }

  async downloadStatementAttachment(
    actor: ActorContext,
    rawStatementId: string,
    rawId: string,
    ipAddress: string,
    correlationId: string
  ) {
    const row = await this.authorizedStatementAttachment(actor, rawStatementId, rawId);
    return this.releaseDownload(actor, row, ipAddress, correlationId);
  }

  private statementSnapshot<T>(
    actor: ActorContext,
    rawStatementId: string,
    missing: () => CanonicalApiException,
    read: (tx: Prisma.TransactionClient, where: Prisma.AttachmentWhereInput) => Promise<T>
  ): Promise<T> {
    const statementId = statementIdParam(rawStatementId);
    return this.prisma.$transaction(
      async (tx) => {
        const origin = await statementAttachmentOrigin(
          tx,
          this.rbacService,
          actor,
          statementId,
          'Bạn không có quyền xem tệp đính kèm của bảng kê này.',
          missing
        );
        return read(tx, {
          merchant_id: actor.merchantId,
          entity_type: 'STATEMENT',
          entity_id: statementId,
          status: 'ACTIVE',
          deleted_at: null,
          ...origin,
        });
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  private authorizedStatementAttachment(
    actor: ActorContext,
    rawStatementId: string,
    rawId: string
  ): Promise<Attachment> {
    const id = attachmentId(rawId);
    return this.statementSnapshot(actor, rawStatementId, attachmentNotFound, async (tx, where) => {
      const row = await tx.attachment.findFirst({ where: { ...where, id } });
      if (!row) throw attachmentNotFound();
      return row;
    });
  }

  /**
   * FEAT-COM-06 Slice A3b2: list active DISCREPANCY attachments for one canonical finding UUID.
   * Authorizes live session and audit + case-write grants before validating inputs, then reuses
   * the discrepancy finding + shipment scope inside the same RepeatableRead snapshot.
   */
  async listFindingAttachments(
    actor: ActorContext,
    rawFindingId: string,
    rawQuery: Record<string, unknown>
  ): Promise<{ data: FormattedAttachment[]; total: number; page: number; page_size: number }> {
    const missing = () =>
      fail(HttpStatus.NOT_FOUND, 'RESOURCE_NOT_FOUND', 'Không tìm thấy phát hiện.');
    return this.discrepancySnapshot(
      actor,
      rawFindingId,
      missing,
      () => parentAttachmentListQuery(rawQuery),
      async (tx, where, query) => {
        const total = await tx.attachment.count({ where });
        const rows = await tx.attachment.findMany({
          where,
          orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
          skip: (query.page - 1) * query.page_size,
          take: query.page_size,
        });
        return { data: rows.map(formatAttachment), total, ...query };
      }
    );
  }

  /** FEAT-COM-06 Slice A3b2: metadata read for one active scoped DISCREPANCY attachment. */
  async getFindingAttachment(
    actor: ActorContext,
    rawFindingId: string,
    rawId: string
  ): Promise<FormattedAttachment> {
    return formatAttachment(await this.authorizedFindingAttachment(actor, rawFindingId, rawId));
  }

  /** FEAT-COM-06 Slice A3b2: audited verified download for one active scoped DISCREPANCY attachment. */
  async downloadFindingAttachment(
    actor: ActorContext,
    rawFindingId: string,
    rawId: string,
    ipAddress: string,
    correlationId: string
  ) {
    const row = await this.authorizedFindingAttachment(actor, rawFindingId, rawId);
    return this.releaseDownload(actor, row, ipAddress, correlationId);
  }

  private discrepancySnapshot<T, V>(
    actor: ActorContext,
    rawFindingId: string,
    missing: () => CanonicalApiException,
    validate: () => V,
    read: (tx: Prisma.TransactionClient, where: Prisma.AttachmentWhereInput, input: V) => Promise<T>
  ): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        const { merchant_id, live, permissions } = await authorizeDiscrepancyActor(
          tx,
          this.rbacService,
          actor,
          'Bạn không có quyền xem tệp đính kèm của phát hiện này.'
        );
        const findingId = findingIdParam(rawFindingId);
        const input = validate();
        const origin = await resolveDiscrepancyOrigin(
          tx,
          merchant_id,
          live,
          permissions,
          findingId,
          missing
        );
        return read(
          tx,
          {
            merchant_id,
            entity_type: 'DISCREPANCY',
            entity_id: findingId,
            status: 'ACTIVE',
            deleted_at: null,
            ...origin,
          },
          input
        );
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  private authorizedFindingAttachment(
    actor: ActorContext,
    rawFindingId: string,
    rawId: string
  ): Promise<Attachment> {
    return this.discrepancySnapshot(
      actor,
      rawFindingId,
      attachmentNotFound,
      () => attachmentId(rawId),
      async (tx, where, id) => {
        const row = await tx.attachment.findFirst({ where: { ...where, id } });
        if (!row) throw attachmentNotFound();
        return row;
      }
    );
  }

  /** Shared verified storage owner, clearance, SHA-256 and ATTACHMENT_ACCESSED release path. */
  private async releaseDownload(
    actor: ActorContext,
    row: Attachment,
    ipAddress: string,
    correlationId: string
  ) {
    // A row whose object lies outside this tenant's A1 prefix or bucket is never read.
    if (!ownsObject(row, actor.merchantId, this.config.S3_BUCKET)) throw attachmentNotFound();
    assertDownloadCleared(row.metadata);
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
    const auditAccess = (db: Prisma.TransactionClient) =>
      writeAttachmentAudit(db, actor, row, ipAddress, correlationId, 'ATTACHMENT_ACCESSED');
    if (row.entity_type === 'RETURN') {
      await this.prisma.$transaction(
        async (tx) => {
          // Keep the clearance check and the audit ordered with quarantine and removal.
          const [current] = await tx.$queryRaw<Pick<Attachment, 'metadata'>[]>`
            SELECT metadata FROM attachments
            WHERE id = ${row.id}::uuid AND merchant_id = ${actor.merchantId}::uuid
              AND entity_type = 'RETURN' AND status = 'ACTIVE' AND deleted_at IS NULL
            FOR SHARE
          `;
          if (!current) throw attachmentNotFound();
          assertDownloadCleared(current.metadata);
          await auditAccess(tx);
        },
        { isolationLevel: 'ReadCommitted' }
      );
    } else {
      await auditAccess(this.prisma);
    }
    return { attachment: formatAttachment(row), bytes, disposition };
  }

  /** Identical RepeatableRead authorization for CLAIM metadata and binary download. */
  private async authorizedClaimAttachment(
    actor: ActorContext,
    rawClaimId: string,
    rawId: string
  ): Promise<Attachment> {
    return this.prisma.$transaction(
      async (tx) => {
        const { merchantId, scopes } = await authorizeClaimReadActor(tx, this.rbacService, actor);
        const claimId = claimIdParam(rawClaimId);
        const id = attachmentId(rawId);
        const parent = await authorizeClaimParent(
          tx,
          merchantId,
          scopes,
          claimId,
          attachmentNotFound
        );
        const row = await tx.attachment.findFirst({
          where: {
            id,
            merchant_id: merchantId,
            entity_type: 'CLAIM',
            entity_id: parent.claimId,
            status: 'ACTIVE',
            deleted_at: null,
          },
        });
        if (!row) throw attachmentNotFound();
        if (!(await claimAttachmentRowInScope(tx, merchantId, scopes, row))) {
          throw claimScopeForbidden();
        }
        return row;
      },
      { isolationLevel: 'RepeatableRead' }
    );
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

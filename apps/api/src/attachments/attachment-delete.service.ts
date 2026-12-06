import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Attachment, Prisma } from '@prisma/client';
import { formatStructuredLog, type AppConfig } from '@shipde/config';
import { CanonicalPermissionCode as Permission } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../branches/branches.service';
import { APP_CONFIG } from '../config.token';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { StorageService } from '../storage/storage.service';
import { assertLiveSession } from '../tracking/tracking-actor';
import { attachmentNotFound, ownsObject } from './attachment-read.service';
import {
  authorizeClaimParent,
  authorizeClaimReadActor,
  claimAttachmentRowInScope,
  claimScopeForbidden,
} from './claim-scope';
import {
  requireBulkDeleteRequest,
  requireDeleteConfirmation,
  requireQuarantineConfirmation,
} from './delete-confirmation';
import { attachmentId, claimIdParam } from './read-query';
import { claimConfirmed, markPurged } from './retention-claims';
import { returnScopes, rowInScope, type ReturnScopes } from './return-scope';
import { writeAttachmentAudit } from './upload-audit';
import { storageUnavailable } from './upload-request.store';
import { formatAttachment } from './upload-result';

export type BulkDeleteErrorCode =
  | 'VALIDATION_ERROR'
  | 'ATTACHMENT_NOT_FOUND'
  | 'SCOPE_FORBIDDEN'
  | 'FORBIDDEN'
  | 'SESSION_INVALID'
  | 'ATTACHMENT_DELETE_PENDING'
  | 'STORAGE_UNAVAILABLE'
  | 'SERVICE_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export type BulkDeleteItemResult =
  | { id: string; status: 'DELETED' }
  | { id: string; status: 'FAILED'; error_code: BulkDeleteErrorCode; retryable: boolean };

export type BulkDeleteReport = {
  succeeded_ids: string[];
  failed_ids: string[];
  results: BulkDeleteItemResult[];
};

const BULK_DELETE_ERRORS: ReadonlyMap<
  string,
  { error_code: BulkDeleteErrorCode; retryable: boolean }
> = new Map([
  ['VALIDATION_ERROR', { error_code: 'VALIDATION_ERROR', retryable: false }],
  ['ATTACHMENT_NOT_FOUND', { error_code: 'ATTACHMENT_NOT_FOUND', retryable: false }],
  ['SCOPE_FORBIDDEN', { error_code: 'SCOPE_FORBIDDEN', retryable: false }],
  ['FORBIDDEN', { error_code: 'FORBIDDEN', retryable: false }],
  ['SESSION_INVALID', { error_code: 'SESSION_INVALID', retryable: false }],
  ['ATTACHMENT_DELETE_PENDING', { error_code: 'ATTACHMENT_DELETE_PENDING', retryable: true }],
  ['STORAGE_UNAVAILABLE', { error_code: 'STORAGE_UNAVAILABLE', retryable: true }],
  ['SERVICE_UNAVAILABLE', { error_code: 'SERVICE_UNAVAILABLE', retryable: true }],
]);

const UUID_LOG_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const logCorrelation = (id: string) => (UUID_LOG_RE.test(id) ? id : `withheld:${randomUUID()}`);

/** Allowlisted canonical error mapping for per-item bulk results; never echoes backend messages. */
export function classifyBulkDeleteError(error: unknown): {
  error_code: BulkDeleteErrorCode;
  retryable: boolean;
  unexpected: boolean;
} {
  if (error instanceof CanonicalApiException) {
    const mapped = BULK_DELETE_ERRORS.get(error.code);
    if (mapped) return { ...mapped, unexpected: false };
  }
  return { error_code: 'INTERNAL_ERROR', retryable: true, unexpected: true };
}

function logUnexpectedBulkItemError(error: unknown, correlationId: string): void {
  const name = error instanceof Error ? error.constructor.name || 'Error' : typeof error;
  console.error(
    formatStructuredLog({
      level: 'error',
      service: 'api',
      message: 'Attachment bulk delete item failed',
      correlationId: logCorrelation(correlationId),
      metadata: { error: name },
    })
  );
}

const pending = () =>
  new CanonicalApiException(409, 'ATTACHMENT_DELETE_PENDING', 'Tệp đính kèm đang được xóa.', true);
const outsideScope = () =>
  new CanonicalApiException(
    403,
    'SCOPE_FORBIDDEN',
    'Bằng chứng hàng hoàn nằm ngoài phạm vi của bạn.'
  );

@Injectable()
export class AttachmentDeleteService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'S3_BUCKET'>
  ) {}

  async authorizeBulk(actor: ActorContext): Promise<void> {
    if (!actor.merchantId || !actor.userId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng.');
    await this.db.$transaction(
      async (tx) => {
        await assertLiveSession(tx, actor);
        await returnScopes(tx, this.rbac, actor, {
          readSnapshot: true,
          denial: 'Bạn không có quyền xóa bằng chứng hàng hoàn.',
        });
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  async bulkRemove(
    actor: ActorContext,
    body: unknown,
    ip: string,
    correlationId: string,
    options: { authorized?: boolean } = {}
  ): Promise<BulkDeleteReport> {
    if (!options.authorized) await this.authorizeBulk(actor);
    const ids = requireBulkDeleteRequest(body);
    const succeeded_ids: string[] = [];
    const failed_ids: string[] = [];
    const results: BulkDeleteItemResult[] = [];
    for (const rawId of ids) {
      try {
        await this.remove(actor, rawId, { confirm: true }, ip, correlationId);
        succeeded_ids.push(rawId);
        results.push({ id: rawId, status: 'DELETED' });
      } catch (error) {
        const { error_code, retryable, unexpected } = classifyBulkDeleteError(error);
        if (unexpected) logUnexpectedBulkItemError(error, correlationId);
        failed_ids.push(rawId);
        results.push({ id: rawId, status: 'FAILED', error_code, retryable });
      }
    }
    return { succeeded_ids, failed_ids, results };
  }

  async remove(
    actor: ActorContext,
    rawId: string,
    body: unknown,
    ip: string,
    correlationId: string
  ) {
    const claimed = await inScopeSnapshot(this.db, async (tx) => {
      if (!actor.merchantId || !actor.userId)
        throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng.');
      await this.rbac.lockAndAuthorizeActor(tx, actor, []);
      await assertLiveSession(tx, actor);
      const scopes = await returnScopes(tx, this.rbac, actor, {
        readSnapshot: true,
        denial: 'Bạn không có quyền xóa bằng chứng hàng hoàn.',
      });
      const id = attachmentId(rawId);
      requireDeleteConfirmation(body);
      const row = await this.authorizedReturn(tx, actor, scopes, id);
      return this.claimDeletion(tx, actor, row, ip, correlationId);
    });
    return this.finishDeletion(actor, claimed, ip, correlationId);
  }

  async quarantine(
    actor: ActorContext,
    rawId: string,
    body: unknown,
    ip: string,
    correlationId: string
  ) {
    return inScopeSnapshot(this.db, async (tx) => {
      if (!actor.merchantId || !actor.userId)
        throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng.');
      await this.rbac.lockAndAuthorizeActor(tx, actor, [Permission.IAM_SHOP_CONFIG]);
      await assertLiveSession(tx, actor);
      const scopes = await returnScopes(tx, this.rbac, actor, {
        readSnapshot: true,
        denial: 'Bạn không có quyền cách ly bằng chứng hàng hoàn.',
      });
      const id = attachmentId(rawId);
      requireQuarantineConfirmation(body);
      const row = await this.authorizedReturn(tx, actor, scopes, id);
      if (row.status !== 'ACTIVE') throw pending();
      const metadata =
        row.metadata && typeof row.metadata === 'object' && !Array.isArray(row.metadata)
          ? row.metadata
          : {};
      if (metadata.scan_status === 'QUARANTINED') return formatAttachment(row);
      const updated = await tx.attachment.updateMany({
        where: { id, merchant_id: actor.merchantId, entity_type: 'RETURN', status: 'ACTIVE' },
        data: { metadata: { ...metadata, scan_status: 'QUARANTINED', scan_clearance: false } },
      });
      if (updated.count !== 1) throw pending();
      const quarantined = await tx.attachment.findFirstOrThrow({
        where: { id, merchant_id: actor.merchantId, entity_type: 'RETURN', status: 'ACTIVE' },
      });
      await writeAttachmentAudit(
        tx,
        actor,
        quarantined,
        ip,
        correlationId,
        'ATTACHMENT_QUARANTINED'
      );
      return formatAttachment(quarantined);
    });
  }

  private async authorizedReturn(
    tx: Prisma.TransactionClient,
    actor: ActorContext,
    scopes: ReturnScopes,
    id: string
  ): Promise<Attachment> {
    const row = await tx.attachment.findFirst({
      where: {
        id,
        merchant_id: actor.merchantId,
        entity_type: 'RETURN',
        status: { in: ['ACTIVE', 'PURGING'] },
      },
    });
    if (!row || !ownsObject(row, actor.merchantId, this.config.S3_BUCKET))
      throw attachmentNotFound();
    if (!rowInScope(row, scopes)) throw outsideScope();
    // Upload accepts either a UUID or tracking code. Refuse any ambiguous match.
    const parents = await tx.returnRecord.findMany({
      where: {
        merchant_id: actor.merchantId,
        shipment: { merchant_id: actor.merchantId },
        OR: [
          ...(isUuid(row.entity_id) ? [{ id: row.entity_id }] : []),
          { tracking_code: row.entity_id },
        ],
      },
      select: { return_warehouse_id: true, shipment: { select: { branch_id: true } } },
      take: 2,
    });
    if (parents.length !== 1) throw attachmentNotFound();
    const parent = parents[0];
    if (
      !rowInScope(
        { warehouse_id: parent.return_warehouse_id, branch_id: parent.shipment.branch_id },
        scopes
      )
    )
      throw outsideScope();
    return row;
  }

  async removeClaim(
    actor: ActorContext,
    rawClaimId: string,
    rawId: string,
    body: unknown,
    ip: string,
    correlationId: string
  ) {
    const claimed = await inScopeSnapshot(this.db, async (tx) => {
      await this.rbac.lockAndAuthorizeActor(tx, actor, []);
      const { merchantId, liveActor, scopes } = await authorizeClaimReadActor(tx, this.rbac, actor);
      const id = attachmentId(rawId);
      const claimId = claimIdParam(rawClaimId);
      requireDeleteConfirmation(body);
      await authorizeClaimParent(tx, merchantId, scopes, claimId, attachmentNotFound);
      const row = await tx.attachment.findFirst({
        where: {
          id,
          merchant_id: merchantId,
          entity_type: 'CLAIM',
          entity_id: claimId,
          status: { in: ['ACTIVE', 'PURGING'] },
          deleted_at: null,
        },
      });
      if (!row || !ownsObject(row, merchantId, this.config.S3_BUCKET)) throw attachmentNotFound();
      if (!(await claimAttachmentRowInScope(tx, merchantId, scopes, row))) {
        throw claimScopeForbidden();
      }
      return this.claimDeletion(tx, liveActor, row, ip, correlationId, claimId);
    });
    return this.finishDeletion(actor, claimed, ip, correlationId);
  }

  private async claimDeletion(
    tx: Prisma.TransactionClient,
    actor: ActorContext,
    row: Attachment,
    ip: string,
    correlationId: string,
    claimId?: string
  ) {
    if (row.status === 'PURGING') throw pending();
    const [claim] = await claimConfirmed(tx, row.merchant_id, row.id, claimId);
    if (!claim) throw pending();
    await writeAttachmentAudit(tx, actor, row, ip, correlationId, 'ATTACHMENT_DELETE_CONFIRMED');
    return { row, claimed_at: claim.claimed_at };
  }

  private async finishDeletion(
    actor: ActorContext,
    { row, claimed_at }: { row: Attachment; claimed_at: Date },
    ip: string,
    correlationId: string
  ) {
    // Only a committed claim can touch storage. An ambiguous outcome stays hidden for A4a recovery.
    await this.storage.deleteObject(row.storage_key).catch(() => {
      throw storageUnavailable();
    });
    await this.db.$transaction(async (tx) => {
      if ((await markPurged(tx, { id: row.id, merchant_id: row.merchant_id, claimed_at })) !== 1)
        throw pending();
      await writeAttachmentAudit(tx, actor, row, ip, correlationId, 'ATTACHMENT_DELETED');
    });
    return { id: row.id, status: 'DELETED' as const };
  }
}

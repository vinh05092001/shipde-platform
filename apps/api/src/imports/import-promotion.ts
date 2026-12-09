import type { Prisma } from '@prisma/client';
import { ImportAuditEvent, ImportStatus, type PromoteImportResponse } from '@shipde/contracts';
import { AddressReferenceStore } from '../addresses/reference-store';
import { CanonicalApiException } from '../auth/auth.service';
import { assertWithinLimit } from '../auth/shop-limits';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import {
  createConcurrencyConflictException,
  isDeadlockOrSerializationError,
  type RbacService,
} from '../rbac/rbac.service';
import { blocked, planBranches } from './branch-promotion-plan';
import { auditImport } from './import-audit';
import { findImport } from './import-detail';
import { isImportTemplate } from './imports.constants';
import { applyWarehousePromotion } from './warehouse-promotion';

export async function promoteImport(
  db: PrismaService,
  rbac: RbacService,
  id: string,
  actor: ActorContext,
  correlationId: string,
  clientIp?: string
): Promise<PromoteImportResponse> {
  const merchantId = actor.merchantId;
  const tenant = { merchant_id: merchantId };
  async function apply(tx: Prisma.TransactionClient): Promise<PromoteImportResponse> {
    await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
    const imp = await findImport(tx, merchantId, id);
    if (!isImportTemplate(imp.template_type))
      throw new CanonicalApiException(
        400,
        'IMPORT_NOT_ELIGIBLE',
        'Không thể áp dụng mẫu nhập dữ liệu này.'
      );
    if (imp.status === ImportStatus.BLOCKED) blocked('Tệp chứa lỗi kiểm tra dữ liệu.');
    if (imp.status === ImportStatus.PROMOTED)
      throw new CanonicalApiException(
        400,
        'IMPORT_ALREADY_PROMOTED',
        'Phiên bản này đã được áp dụng.'
      );
    if (imp.status !== ImportStatus.STAGED)
      throw new CanonicalApiException(
        400,
        'IMPORT_NOT_ELIGIBLE',
        'Chỉ có thể áp dụng phiên bản đã xác thực.'
      );
    const series = { ...tenant, template_type: imp.template_type };
    const newer = await tx.import.findFirst({
      where: { ...series, revision: { gt: imp.revision } },
      select: { id: true },
    });
    if (newer)
      throw new CanonicalApiException(400, 'REVISION_NOT_LATEST', 'Đã có phiên bản mới hơn.');

    // A permission or scope revocation must serialize with writes authorized by the previous grant:
    // re-read the effective permissions and the grants from the same locked user row. Every audit
    // below records this locked snapshot, not the request actor (COM-04-09).
    const { actorSnapshot, permSet } = await rbac.lockAndAuthorizeActor(tx, actor, []);
    if (!permSet.has('iam:shop_config'))
      throw new CanonicalApiException(
        403,
        'FORBIDDEN',
        'Bạn không có quyền áp dụng phiên bản này.'
      );
    async function applyBranches() {
      const [user] = await tx.$queryRaw<{ role: string; store_scopes: string[] }[]>`
      SELECT role, store_scopes FROM users
      WHERE merchant_id = ${merchantId}::uuid AND id = ${actor.userId}::uuid AND lower(status) = 'active'
      FOR SHARE
    `;
      // Owners are unrestricted, matching BranchesService.checkActorBranchScope.
      const grants = user?.role === 'OWNER' ? ['*'] : (user?.store_scopes ?? []);
      const { changes, displaced, replacementRow } = await planBranches(tx, imp, grants);
      const auditBranch = (
        action: string,
        branch: { id: string; status: string; is_default: boolean; phone: string | null },
        row: number,
        before?: { status: string; is_default: boolean; phone: string | null }
      ) =>
        auditImport(
          tx,
          merchantId,
          actorSnapshot,
          correlationId,
          clientIp,
          action,
          'branch',
          branch.id,
          {
            import_id: imp.id,
            revision: imp.revision,
            row_number: row,
            status: branch.status,
            is_default: branch.is_default,
            // `phone` is the column the branch API reads and writes.
            contact_phone: branch.phone,
          },
          before && {
            status: before.status,
            is_default: before.is_default,
            contact_phone: before.phone,
          }
        );

      // FEAT-ADM-06 D5: only a net gain of active branches is checked against the limit.
      const isActive = (status?: string | null) =>
        String(status ?? 'ACTIVE').toUpperCase() === 'ACTIVE';
      let adding = 0;
      for (const { data, existing } of changes.values()) {
        const was = existing ? isActive(existing.status) : false;
        adding += Number(isActive(data.status ?? existing?.status)) - Number(was);
      }
      if (adding > 0) await assertWithinLimit(tx, merchantId, 'max_branches', adding);

      if (displaced && !changes.has(displaced.code.toUpperCase())) {
        const updated = await tx.branch.update({
          where: { ...tenant, id: displaced.id },
          data: { is_default: false },
        });
        await auditBranch('BRANCH_UPDATED', updated, replacementRow!, displaced);
      }
      for (const { row, data, existing } of changes.values()) {
        if (displaced && existing?.id === displaced.id) data.is_default = false;
        const branch = existing
          ? await tx.branch.update({
              where: { ...tenant, id: existing.id },
              data: { ...data, code: existing.code },
            })
          : await tx.branch.create({ data: { ...tenant, ...data } });
        await auditBranch(existing ? 'BRANCH_UPDATED' : 'BRANCH_CREATED', branch, row, existing);
      }
      return changes.size;
    }
    const promotedRows =
      imp.template_type === 'branches'
        ? await applyBranches()
        : await applyWarehousePromotion(
            tx,
            new AddressReferenceStore(db),
            imp,
            actorSnapshot,
            correlationId,
            clientIp
          );
    const promotedAt = new Date();
    await tx.import.update({
      where: { ...tenant, id: imp.id, status: ImportStatus.STAGED },
      data: {
        status: ImportStatus.PROMOTED,
        promoted_at: promotedAt,
        promoted_by_user_id: actorSnapshot.userId,
      },
    });
    const superseded = await tx.import.updateMany({
      where: { ...series, status: ImportStatus.PROMOTED, revision: { lt: imp.revision } },
      data: { status: ImportStatus.SUPERSEDED },
    });
    const data = {
      id: imp.id,
      status: ImportStatus.PROMOTED,
      promoted_at: promotedAt.toISOString(),
      promoted_rows_count: promotedRows,
      superseded_revisions_count: superseded.count,
    };
    await auditImport(
      tx,
      merchantId,
      actorSnapshot,
      correlationId,
      clientIp,
      ImportAuditEvent.IMPORT_PROMOTED,
      'import',
      imp.id,
      {
        ...data,
        revision: imp.revision,
        file_hash: imp.file_hash,
        template_type: imp.template_type,
      }
    );
    return { success: true, data, meta: { correlation_id: correlationId } };
  }
  // The actor lock takes the user row and then its role, while role deletion locks the role and then
  // its assignees, so PostgreSQL may abort this transaction as a deadlock victim. Nothing was
  // written, so it is retried in a fresh transaction; only a persistent conflict answers 409.
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await db.$transaction(apply, { timeout: 120_000 });
    } catch (error) {
      if (error instanceof CanonicalApiException) throw error;
      if (!isDeadlockOrSerializationError(error)) throw promotionFailed();
      if (attempt >= PROMOTION_ATTEMPTS) throw createConcurrencyConflictException();
    }
  }
}

const PROMOTION_ATTEMPTS = 3;

function promotionFailed(): CanonicalApiException {
  return new CanonicalApiException(
    500,
    'INTERNAL_ERROR',
    'Không thể hoàn tất việc áp dụng phiên bản.'
  );
}

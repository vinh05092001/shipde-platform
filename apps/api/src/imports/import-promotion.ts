import type { Prisma } from '@prisma/client';
import { ImportAuditEvent, ImportStatus, type PromoteImportResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { blocked, planBranches } from './branch-promotion-plan';
import { auditImport } from './import-audit';
import { findImport } from './import-detail';

export async function promoteImport(
  db: PrismaService,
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

    // A scope revocation must serialize with writes authorized by the previous grant.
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
      branch: { id: string; status: string; is_default: boolean },
      row: number,
      phone?: string | null,
      before?: { status: string; is_default: boolean }
    ) =>
      auditImport(
        tx,
        merchantId,
        actor,
        correlationId,
        clientIp,
        action,
        'branch',
        branch.id,
        {
          import_id: id,
          revision: imp.revision,
          row_number: row,
          status: branch.status,
          is_default: branch.is_default,
          contact_phone: phone ?? null,
        },
        before && { status: before.status, is_default: before.is_default }
      );

    if (displaced && !changes.has(displaced.code.toUpperCase())) {
      const updated = await tx.branch.update({
        where: { ...tenant, id: displaced.id },
        data: { is_default: false },
      });
      await auditBranch('BRANCH_UPDATED', updated, replacementRow!, undefined, displaced);
    }
    for (const { row, data, existing } of changes.values()) {
      if (displaced && existing?.id === displaced.id) data.is_default = false;
      const branch = existing
        ? await tx.branch.update({
            where: { ...tenant, id: existing.id },
            data: { ...data, code: existing.code },
          })
        : await tx.branch.create({ data: { ...tenant, ...data } });
      await auditBranch(
        existing ? 'BRANCH_UPDATED' : 'BRANCH_CREATED',
        branch,
        row,
        branch.contact_phone,
        existing
      );
    }
    const promotedAt = new Date();
    await tx.import.update({
      where: { ...tenant, id, status: ImportStatus.STAGED },
      data: {
        status: ImportStatus.PROMOTED,
        promoted_at: promotedAt,
        promoted_by_user_id: actor.userId,
      },
    });
    const superseded = await tx.import.updateMany({
      where: { ...series, status: ImportStatus.PROMOTED, revision: { lt: imp.revision } },
      data: { status: ImportStatus.SUPERSEDED },
    });
    const data = {
      id,
      status: ImportStatus.PROMOTED,
      promoted_at: promotedAt.toISOString(),
      promoted_rows_count: changes.size,
      superseded_revisions_count: superseded.count,
    };
    await auditImport(
      tx,
      merchantId,
      actor,
      correlationId,
      clientIp,
      ImportAuditEvent.IMPORT_PROMOTED,
      'import',
      id,
      {
        ...data,
        revision: imp.revision,
        file_hash: imp.file_hash,
        template_type: imp.template_type,
      }
    );
    return { success: true, data, meta: { correlation_id: correlationId } };
  }
  try {
    return await db.$transaction(apply, { timeout: 120_000 });
  } catch (error) {
    if (error instanceof CanonicalApiException) throw error;
    throw new CanonicalApiException(
      500,
      'INTERNAL_ERROR',
      'Không thể hoàn tất việc áp dụng phiên bản.'
    );
  }
}

import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { BranchActivityResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../../auth/auth.service';
import { PrismaService } from '../../prisma/prisma.service';
import { isUserActiveStatus, RbacService } from '../../rbac/rbac.service';
import type { ActorContext } from '../../rbac/rbac.dto';
import { isUuid } from '../branches.service';
import { readActivityPage, type ActivityQuery } from './paging';
import { auditCorrelationReason } from '../../audit/audit-correlation';

export const branchReadPermissions = ['iam:shop_config', 'iam:shop_view'] as const;

export interface SessionIdentity {
  userId: string;
  merchantId: string | null;
}

async function authorizeActivity(
  rbac: RbacService,
  tx: Prisma.TransactionClient,
  session: SessionIdentity,
  branchId: string,
  correlationId: string
) {
  const { userId, merchantId } = session;
  async function deny(missing = false) {
    // Audit both parent misses identically. No cross-tenant lookup, supplied ID,
    // cursor, IP or client-supplied merchant hint belongs in this stream.
    await tx.auditLog.create({
      data: {
        merchant_id: merchantId,
        user_id: userId,
        entity_type: 'security',
        entity_id: userId,
        action: 'BRANCH_ACTIVITY_READ_DENIED',
        reason: auditCorrelationReason(correlationId),
      },
    });
    return missing
      ? new CanonicalApiException(
          HttpStatus.NOT_FOUND,
          'BRANCH_NOT_FOUND',
          'Không tìm thấy thông tin chi nhánh',
          false
        )
      : new CanonicalApiException(
          HttpStatus.FORBIDDEN,
          'FORBIDDEN',
          'Bạn không có quyền xem lịch sử chi nhánh',
          false
        );
  }

  if (!merchantId) return deny();
  const user = await tx.user.findFirst({
    where: { id: userId, merchant_id: merchantId },
    select: { role: true, status: true, store_scopes: true },
  });
  // The branch pilot has no persisted consent grant for a platform operator.
  if (!user || !isUserActiveStatus(user.status) || user.role === 'PLATFORM_ADMIN') return deny();

  // Effective permissions come from the shared resolver, read in this transaction.
  const grants = new Set(
    await rbac.getActorPermissions({ userId, merchantId } as ActorContext, tx)
  );
  if (!grants.has('audit:view') || !branchReadPermissions.some((code) => grants.has(code)))
    return deny();

  if (!isUuid(branchId)) return deny(true);
  const branch = await tx.branch.findFirst({
    where: { merchant_id: merchantId, id: branchId.trim() },
    select: { id: true, code: true },
  });
  if (!branch) return deny(true);
  if (
    user.role !== 'OWNER' &&
    !['*', branch.id, branch.code].some((scope) => user.store_scopes.includes(scope))
  ) {
    return deny();
  }
  return { merchantId, branchId: branch.id };
}

@Injectable()
export class BranchActivityService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async list(
    session: SessionIdentity,
    id: string,
    query: ActivityQuery,
    correlationId: string
  ): Promise<BranchActivityResponse> {
    const result = await this.prisma.$transaction(
      async (tx) => {
        const parent = await authorizeActivity(this.rbac, tx, session, id, correlationId);
        if (parent instanceof CanonicalApiException) return parent;
        return readActivityPage(tx, parent.merchantId, parent.branchId, query);
      },
      { isolationLevel: 'RepeatableRead' }
    );
    // Throw after committing the sanitized denial event.
    if (result instanceof CanonicalApiException) throw result;
    return { success: true, data: result, meta: { correlation_id: correlationId } };
  }
}

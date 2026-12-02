import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CarrierFallbackPlan } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { uuid } from '../carrier-accounts/carrier-account-input';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { fallbackPlan, MATRIX_EVIDENCE_DATE } from './fallback-plan';

/** D1: the audience that may read carrier evidence, held by Owner, Ops/CSKH and Finance. */
export const FALLBACK_PERMISSION = 'iam:carrier_catalog:read';

function notFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy tài khoản hãng');
}

/** FEAT-CAR-09 A1: the explicit API-or-fallback plan of one carrier account in the caller's scope. */
@Injectable()
export class CarrierFallbackService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async plan(actor: ActorContext, accountId: string): Promise<CarrierFallbackPlan> {
    if (!uuid.test(accountId)) {
      throw new CanonicalApiException(400, 'VALIDATION_ERROR', 'Mã tài khoản hãng không hợp lệ');
    }
    // One snapshot for the permission, the caller's scopes and the account row (D3): the guard's
    // check is repeated under the locked actor row so a concurrent role or scope change cannot
    // pair a permission from before it with a scope from after it.
    const account = await this.db.$transaction(
      async (tx) => {
        await this.rbac.lockAndAuthorizeActor(tx, actor, [FALLBACK_PERMISSION]);
        return this.findInScope(tx, actor, accountId);
      },
      { isolationLevel: 'RepeatableRead' }
    );
    return {
      account_id: account.id,
      carrier_code: account.carrier_code,
      account_status: account.status,
      evidence_date: MATRIX_EVIDENCE_DATE,
      capabilities: fallbackPlan(account),
    };
  }

  private async findInScope(tx: Prisma.TransactionClient, actor: ActorContext, id: string) {
    const merchant_id = actor.merchantId;
    if (!merchant_id || !actor.userId) notFound();
    const user = await tx.user.findFirst({
      where: { id: actor.userId, merchant_id },
      select: {
        role: true,
        custom_role_id: true,
        store_scopes: true,
        warehouse_scopes: true,
        carrier_account_scopes: true,
      },
    });
    if (!user || user.role === 'PLATFORM_ADMIN') notFound();
    const { role, custom_role_id, ...scopes } = user;
    const scope = accountScope({ owner: role === 'OWNER' && !custom_role_id, ...scopes });
    // Foreign, missing and out-of-scope accounts are indistinguishable (D3).
    const account = await tx.carrierAccount.findFirst({
      where: { AND: [{ id, merchant_id }, scope] },
      select: {
        id: true,
        carrier_code: true,
        status: true,
        environment: true,
        permission_profile: true,
      },
    });
    return account ?? notFound();
  }
}

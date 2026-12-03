import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CarrierFallbackPlan } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { uuid } from '../carrier-accounts/carrier-account-input';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { effectiveCapabilities } from '../carrier-capabilities/capability-catalog';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { accountStatuses } from '../carrier-health/call-stats';
import { CarrierIsolationService } from '../carrier-isolation/carrier-isolation.service';
import { fallbackPlan, MATRIX_EVIDENCE_DATE, type LiveSignals } from './fallback-plan';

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
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(CapabilityRegistry) private readonly registry: CapabilityRegistry,
    @Inject(CarrierIsolationService) private readonly isolation: CarrierIsolationService
  ) {}

  async plan(actor: ActorContext, accountId: string): Promise<CarrierFallbackPlan> {
    if (!uuid.test(accountId)) {
      throw new CanonicalApiException(400, 'VALIDATION_ERROR', 'Mã tài khoản hãng không hợp lệ');
    }
    // One snapshot for the permission, the caller's scopes and the account row (D3): the guard's
    // check is repeated under the locked actor row so a concurrent role or scope change cannot
    // pair a permission from before it with a scope from after it.
    // B (D8): the account's health and capability evidence are read in the same snapshot.
    const { account, health, evidence } = await this.db.$transaction(
      async (tx) => {
        await this.rbac.lockAndAuthorizeActor(tx, actor, [FALLBACK_PERMISSION]);
        const row = await this.findInScope(tx, actor, accountId);
        const merchant = actor.merchantId as string;
        const statuses = await accountStatuses(tx, merchant, [row.id]);
        const rows = row.environment ? await this.registry.evidenceFor(tx, merchant, [row.id]) : [];
        return { account: row, health: statuses.get(row.id) ?? 'UNKNOWN', evidence: rows };
      },
      { isolationLevel: 'RepeatableRead' }
    );
    // Circuits live in this process (CAR-08); only this merchant's account is ever read.
    const circuits = this.isolation.snapshot(actor.merchantId as string, [account.id]);
    const live: LiveSignals = {
      health,
      openCircuits: new Set(circuits.filter((c) => c.state !== 'CLOSED').map((c) => c.capability)),
      registry: account.environment
        ? new Map(
            effectiveCapabilities(account.carrier_code, account.environment, evidence).map((v) => [
              v.capability,
              v,
            ])
          )
        : null,
    };
    return {
      account_id: account.id,
      carrier_code: account.carrier_code,
      account_status: account.status,
      evidence_date: MATRIX_EVIDENCE_DATE,
      capabilities: fallbackPlan(account, live),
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

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CATALOG_REVISION, type CarrierCode } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { ELIGIBILITY_RULES, RULES_VERSION, type EligibilityRules } from './eligibility-rules';
import { fromProbe, inputHash, precheck, type Candidate } from './evaluate';
import type { ServiceabilityInput } from './serviceability-input';
import {
  SERVICEABILITY_PROBE,
  probeWithDeadline,
  type ServiceabilityProbe,
} from './serviceability-probe';

/** Checking options is part of quoting, so the quote capability gates it. */
export const SERVICEABILITY_PERMISSION = 'shipment:quote_carrier';
/** Bounds the carrier calls one request can start. */
export const MAX_ACCOUNTS = 20;

function forbidden(): never {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền kiểm tra khả năng giao');
}

/** FEAT-AVL-01 Slice A1: eligibility of every connected account and service in the caller's scope. */
@Injectable()
export class ServiceabilityService {
  private readonly logger = new Logger(ServiceabilityService.name);

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(ELIGIBILITY_RULES) private readonly rules: EligibilityRules,
    @Inject(SERVICEABILITY_PROBE) private readonly probe: ServiceabilityProbe
  ) {}

  async check(actor: ActorContext, input: ServiceabilityInput, correlationId: string) {
    const candidates = await this.candidates(actor, correlationId);
    const now = new Date();
    // Carriers are asked after the snapshot commits, in parallel, each within its own deadline.
    const options = await Promise.all(
      candidates.map(async (candidate) => {
        const { account, service } = candidate;
        const result =
          precheck(candidate, input, this.rules, now) ??
          fromProbe(await probeWithDeadline(this.probe, { ...candidate, input }));
        return {
          carrier_account_id: account.id,
          carrier_code: account.carrier_code,
          environment: account.environment,
          service_code: service.code,
          service_type: service.service_type,
          availability: result.availability,
          reasons: result.reasons,
          input_hash: inputHash(candidate, input),
        };
      })
    );
    return { rules_version: RULES_VERSION, catalog_revision: CATALOG_REVISION, options };
  }

  /** Permission, grants, accounts and services come from one RepeatableRead snapshot. */
  private async candidates(actor: ActorContext, correlationId: string): Promise<Candidate[]> {
    try {
      return await this.db.$transaction((tx) => this.load(tx, actor), {
        isolationLevel: 'RepeatableRead',
      });
    } catch (err) {
      if (err instanceof CanonicalApiException) throw err;
      // Only the class name: driver messages can echo query arguments.
      const kind = err instanceof Error ? err.constructor.name : typeof err;
      this.logger.warn(`serviceability load failed ${kind} correlation_id=${correlationId}`);
      throw new CanonicalApiException(
        503,
        'SERVICE_UNAVAILABLE',
        'Chưa kiểm tra được khả năng giao lúc này',
        true,
        'Vui lòng thử lại sau'
      );
    }
  }

  private async load(tx: Prisma.TransactionClient, actor: ActorContext): Promise<Candidate[]> {
    const merchantId = actor.merchantId;
    if (!merchantId || !actor.userId) forbidden();
    const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
    if (actorSnapshot.role === 'PLATFORM_ADMIN' || !permSet.has(SERVICEABILITY_PERMISSION))
      forbidden();
    const user = await tx.user.findFirst({
      where: { id: actor.userId, merchant_id: merchantId },
      select: {
        role: true,
        custom_role_id: true,
        store_scopes: true,
        warehouse_scopes: true,
        carrier_account_scopes: true,
      },
    });
    if (!user) forbidden();
    const { role, custom_role_id, ...scopes } = user;
    const grants = { owner: role === 'OWNER' && !custom_role_id, ...scopes };
    const accounts = await tx.carrierAccount.findMany({
      // Legacy rows without an environment cannot authorize operations (FEAT-CAR-02 D10).
      where: {
        AND: [{ merchant_id: merchantId, environment: { not: null } }, accountScope(grants)],
      },
      select: { id: true, carrier_code: true, environment: true, status: true, expires_at: true },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      take: MAX_ACCOUNTS,
    });
    if (!accounts.length) return [];
    const services = await tx.carrierService.findMany({
      where: {
        catalogRevision: CATALOG_REVISION,
        isActive: true,
        carrierCode: { in: [...new Set(accounts.map((a) => a.carrier_code))] },
      },
      select: { carrierCode: true, code: true, serviceType: true, evidenceLevel: true },
      orderBy: [{ code: 'asc' }],
    });
    return accounts.flatMap((a) =>
      services
        .filter((s) => s.carrierCode === a.carrier_code)
        .map((s) => ({
          account: {
            id: a.id,
            carrier_code: a.carrier_code as CarrierCode,
            environment: a.environment ?? '',
            status: a.status,
            expires_at: a.expires_at,
          },
          service: { code: s.code, service_type: s.serviceType, evidence_level: s.evidenceLevel },
        }))
    );
  }
}

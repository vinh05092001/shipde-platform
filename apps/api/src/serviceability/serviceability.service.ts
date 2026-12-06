import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { formatStructuredLog } from '@shipde/config';
import type { CarrierCode } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { readLiveCatalogRevision } from '../carrier-catalog/live-revision';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService, isUserActiveStatus } from '../rbac/rbac.service';
import { isSessionUsable } from '../session/session.service';
import { ELIGIBILITY_RULES, RULES_VERSION, type EligibilityRules } from './eligibility-rules';
import { fromProbe, inputHash, precheck, type Candidate } from './evaluate';
import { loggableCorrelationId } from './serviceability-exception.filter';
import type { ServiceabilityInput } from './serviceability-input';
import {
  SERVICEABILITY_PROBE,
  frozenCopy,
  probeRequest,
  probeWithDeadline,
  type ServiceabilityProbe,
} from './serviceability-probe';

/** Checking options is part of quoting, so the quote capability gates it. */
export const SERVICEABILITY_PERMISSION = 'shipment:quote_carrier';
/** Bounds the carrier calls one request can start. */
export const MAX_ACCOUNTS = 20;

type CatalogCandidates = { revision: string; candidates: Candidate[] };

function sessionInvalid(): never {
  throw new CanonicalApiException(
    401,
    'SESSION_INVALID',
    'Phiên làm việc đã hết hạn hoặc bị thu hồi',
    false,
    'LOGIN'
  );
}

function forbidden(): never {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền kiểm tra khả năng giao');
}

/** FEAT-AVL-01 Slice A1: eligibility of every connected account and service in the caller's scope. */
@Injectable()
export class ServiceabilityService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(ELIGIBILITY_RULES) private readonly rules: EligibilityRules,
    @Inject(SERVICEABILITY_PROBE) private readonly probe: ServiceabilityProbe
  ) {}

  async check(actor: ActorContext, submitted: ServiceabilityInput, correlationId: string) {
    // Hashes bind the submitted input and are taken before any adapter runs (D7); every probe
    // gets its own frozen copy (probeWithDeadline), so none can change another's input.
    const input = frozenCopy(submitted);
    const { revision, candidates } = await this.candidates(actor, correlationId);
    const hashes = candidates.map((candidate) => inputHash(candidate, input));
    const now = new Date();
    // Carriers are asked after the snapshot commits, in parallel, each within its own deadline.
    const options = await Promise.all(
      candidates.map(async (candidate, i) => {
        const { account, service } = candidate;
        const result =
          precheck(candidate, input, this.rules, now) ??
          fromProbe(await probeWithDeadline(this.probe, probeRequest(candidate, input)));
        return {
          carrier_account_id: account.id,
          carrier_code: account.carrier_code,
          environment: account.environment,
          service_code: service.code,
          service_type: service.service_type,
          availability: result.availability,
          reasons: result.reasons,
          input_hash: hashes[i],
        };
      })
    );
    return { rules_version: RULES_VERSION, catalog_revision: revision, options };
  }

  /** Permission, grants, accounts and services come from one RepeatableRead snapshot. */
  private async candidates(actor: ActorContext, correlationId: string): Promise<CatalogCandidates> {
    try {
      return await this.db.$transaction((tx) => this.load(tx, actor), {
        isolationLevel: 'RepeatableRead',
      });
    } catch (err) {
      if (err instanceof CanonicalApiException) throw err;
      // Only the class name: driver messages can echo query arguments.
      // Production runs Nest with logger: false, so this goes to the console as structured JSON.
      const kind = err instanceof Object ? err.constructor.name : typeof err;
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'serviceability load failed',
          correlationId: loggableCorrelationId(correlationId),
          metadata: { error: kind },
        })
      );
      throw new CanonicalApiException(
        503,
        'SERVICE_UNAVAILABLE',
        'Chưa kiểm tra được khả năng giao lúc này',
        true,
        'Vui lòng thử lại sau'
      );
    }
  }

  /**
   * Read-only, so ordinary reads (no FOR UPDATE): locking the actor's role rows would serialize
   * every shop on the system roles and can deadlock with role deletion. The snapshot still
   * re-checks the session with the guard's own rules.
   */
  private async load(
    tx: Prisma.TransactionClient,
    actor: ActorContext
  ): Promise<CatalogCandidates> {
    const merchantId = actor.merchantId;
    if (!merchantId || !actor.userId) forbidden();
    const session = actor.sessionId
      ? await tx.deviceSession.findFirst({
          where: { id: actor.sessionId, user_id: actor.userId, merchant_id: merchantId },
          select: { status: true, is_revoked: true, expires_at: true, last_active_at: true },
        })
      : null;
    if (!session || !isSessionUsable(session)) sessionInvalid();
    const user = await tx.user.findFirst({
      where: { id: actor.userId, merchant_id: merchantId },
      select: {
        status: true,
        role: true,
        custom_role_id: true,
        store_scopes: true,
        warehouse_scopes: true,
        carrier_account_scopes: true,
      },
    });
    if (!user || !isUserActiveStatus(user.status) || user.role === 'PLATFORM_ADMIN') forbidden();
    const permissions = await this.rbac.getActorPermissions(
      { ...actor, role: user.role, customRoleId: user.custom_role_id },
      tx
    );
    if (!permissions.includes(SERVICEABILITY_PERMISSION)) forbidden();
    const { status: _status, role, custom_role_id, ...scopes } = user;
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
    const revision = await readLiveCatalogRevision(tx);
    if (!accounts.length) return { revision, candidates: [] };
    const services = await tx.carrierService.findMany({
      where: {
        catalogRevision: revision,
        isActive: true,
        carrierCode: { in: [...new Set(accounts.map((a) => a.carrier_code))] },
      },
      select: { carrierCode: true, code: true, serviceType: true, evidenceLevel: true },
      orderBy: [{ code: 'asc' }],
    });
    const candidates = accounts.flatMap((a) =>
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
    return { revision, candidates };
  }
}

import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { APP_CONFIG } from '../config.token';
import { type AppConfig, redactSensitiveData } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { accountStatuses } from '../carrier-health/call-stats';
import { PrismaService } from '../prisma/prisma.service';
import { isMfaAssuranceFresh, RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isDatabaseConnectivityError } from '../rbac/db-connectivity';
import {
  aliasTooLong,
  connectRequest,
  credentialToken,
  type ConnectRequest,
  type SealIntent,
} from './carrier-account-input';
import {
  ACCOUNT_OPTION_PERMISSIONS,
  accountScope,
  assertLiveSession,
  authorizeTarget,
  loadGrants,
} from './carrier-account-scope';
import { createAccount, findPrior, keyHash, replay, type Caller } from './carrier-account-store';
import { logFailure as log } from './carrier-accounts-exception.filter';
import { profileScope } from './carrier-profile-authority';
import { CarrierVault } from './carrier-vault';
import { VerificationQueue } from './verification-queue';
import { auditCorrelationId } from '../audit/audit-correlation';

const RETRY = 'Thử lại sau với cùng Idempotency-Key';
/** A lost acknowledgement is also an error path, so the outcome is unknown, not "nothing saved". */
export const OUTCOME_UNKNOWN =
  'Chưa xác nhận được kết quả kết nối; hãy thử lại với cùng Idempotency-Key';
const UNAVAILABLE = 'Chưa thể kết nối tài khoản vận chuyển lúc này; chưa có gì được lưu';
const NOT_SAVED = 'Không thể xử lý yêu cầu kết nối; chưa có gì được lưu';
type Page = { page: number; page_size: number };
/** A unique-key race or a serialization failure: the retry's fresh snapshot sees the winner. */
const RACE = new Set(['P2002', 'P2034']);
const isRace = (err: unknown) =>
  err instanceof Prisma.PrismaClientKnownRequestError && RACE.has(err.code);

/** Connect and list carrier accounts within the caller's live grants (FEAT-CAR-02). */
@Injectable()
export class CarrierAccountsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(CarrierVault) private readonly vault: CarrierVault,
    @Inject(VerificationQueue) private readonly queue: VerificationQueue,
    @Inject(APP_CONFIG)
    private readonly config: Pick<AppConfig, 'CARRIER_MODE'> = { CARRIER_MODE: 'disabled' }
  ) {}

  async list(actor: ActorContext, page: Page, correlationId: string) {
    try {
      // One snapshot for permissions, grants and rows, so a concurrent role and grant change
      // cannot be combined half-old, half-new.
      return await this.db.$transaction((tx) => this.listInScope(tx, actor, page), {
        isolationLevel: 'RepeatableRead',
      });
    } catch (err) {
      if (err instanceof CanonicalApiException) throw err;
      log('carrier account list failed', correlationId, err);
      throw new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', 'Chưa tải được tài khoản', true);
    }
  }

  private async listInScope(tx: Prisma.TransactionClient, actor: ActorContext, page: Page) {
    // Ordinary reads, no locks: a session that lapsed after the guard is caught on this snapshot.
    await assertLiveSession(tx, actor);
    const permissions = new Set(await this.rbac.getActorPermissions(actor, tx));
    const grants = await loadGrants(tx, actor, permissions);
    const rows = await tx.carrierAccount.findMany({
      // Legacy rows have no environment and stay outside this projection until migrated (A2).
      where: {
        AND: [{ merchant_id: actor.merchantId, environment: { not: null } }, accountScope(grants)],
      },
      select: {
        id: true,
        carrier_code: true,
        label: true,
        environment: true,
        permission_profile: true,
        merchant_id: true,
        warehouse_id: true,
        status: true,
        credential_versions: {
          where: { merchant_id: actor.merchantId, status: 'CURRENT' },
          select: { expires_at: true },
          // Detect ambiguous historical state without reading the full version history.
          take: 2,
        },
        created_at: true,
      },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      skip: (page.page - 1) * page.page_size,
      take: page.page_size,
    });
    // FEAT-CAR-07 AC-06: the health view's status, evaluated in this same snapshot.
    const health = await accountStatuses(
      tx,
      actor.merchantId as string,
      rows.map((r) => r.id)
    );
    return rows.map((r) => ({
      id: r.id,
      carrier_code: r.carrier_code,
      alias: r.label,
      environment: r.environment,
      permission_profile: r.permission_profile,
      scope: { shop_id: r.merchant_id, warehouse_id: r.warehouse_id },
      status: r.status,
      health: health.get(r.id) ?? 'UNKNOWN',
      credential_expires_at:
        r.status !== 'REVOKED' && r.credential_versions.length === 1
          ? (r.credential_versions[0]?.expires_at?.toISOString() ?? null)
          : null,
      created_at: r.created_at.toISOString(),
    }));
  }

  /**
   * Picker read (FEAT-RBAC-01 follow-up 2026-12-09): the same tenant and scope filter as `list`, for
   * any role whose job selects an account, projected to non-secret metadata only. No credential
   * version, vault reference, external account reference or health detail is read.
   */
  async options(actor: ActorContext, page: Page, correlationId: string) {
    try {
      return await this.db
        .$transaction(
          async (tx) => {
            await assertLiveSession(tx, actor);
            const permissions = new Set(await this.rbac.getActorPermissions(actor, tx));
            const grants = await loadGrants(tx, actor, permissions, ACCOUNT_OPTION_PERMISSIONS);
            return tx.carrierAccount.findMany({
              where: {
                AND: [
                  { merchant_id: actor.merchantId, environment: { not: null } },
                  accountScope(grants),
                ],
              },
              select: {
                id: true,
                carrier_code: true,
                label: true,
                environment: true,
                permission_profile: true,
                status: true,
                warehouse_id: true,
              },
              orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
              skip: (page.page - 1) * page.page_size,
              take: page.page_size,
            });
          },
          { isolationLevel: 'RepeatableRead' }
        )
        .then((rows) =>
          rows.map((r) => ({
            id: r.id,
            carrier_code: r.carrier_code,
            alias: r.label,
            environment: r.environment,
            permission_profile: r.permission_profile,
            status: r.status,
            warehouse_id: r.warehouse_id,
          }))
        );
    } catch (err) {
      if (err instanceof CanonicalApiException) throw err;
      log('carrier account options failed', correlationId, err);
      throw new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', 'Chưa tải được tài khoản', true);
    }
  }

  async connect(actor: ActorContext, body: unknown, key: unknown, correlationId: string) {
    const merchantId = actor.merchantId;
    const userId = actor.userId;
    if (!merchantId || !userId || !actor.sessionId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const caller = { merchantId, userId, correlationId };
    const request = connectRequest(body, key, this.config.CARRIER_MODE === 'live');
    // Set once the write may start: only then can a failure hide a committed command.
    const progress = { commandStarted: false };
    try {
      try {
        return await this.connectOnce(actor, caller, request, progress);
      } catch (err) {
        // Retried once: a second race or serialization failure is not a lost race but a fault.
        if (!isRace(err)) throw err;
        return await this.connectOnce(actor, caller, request, progress);
      }
    } catch (err) {
      if (err instanceof CanonicalApiException) {
        if (err.getStatus() === 403) await this.auditDenied(caller, err.code);
        throw err;
      }
      // Never log the error itself: driver messages can echo query arguments.
      log('carrier connect failed', correlationId, err);
      if (progress.commandStarted) {
        throw new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', OUTCOME_UNKNOWN, true, RETRY);
      }
      // Failed before the write (e.g. the authorization read), so nothing was saved (FEAT-RBAC-01-F1).
      if (isDatabaseConnectivityError(err)) {
        throw new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', UNAVAILABLE, true);
      }
      throw new CanonicalApiException(500, 'INTERNAL_ERROR', NOT_SAVED);
    }
  }

  /** One RepeatableRead attempt: tenant lock, live permissions and grants, then the write. */
  private connectOnce(
    actor: ActorContext,
    caller: Caller,
    request: ConnectRequest,
    progress: { commandStarted: boolean }
  ) {
    const { merchantId } = caller;
    return this.db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
        const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
        // lockAndAuthorizeActor checks only the absolute expiry; apply the inactivity rule too.
        await assertLiveSession(tx, actorSnapshot);
        const grants = await loadGrants(tx, actorSnapshot, permSet);
        if ('partner' in request) partnerRequired();
        const { intent } = request;
        if (intent.permission_profile === 'ACTION') {
          // Operator decision 2026-12-05 (D23): reuse FEAT-CAR-03 authorizer and fresh MFA check.
          await profileScope(tx, actorSnapshot, permSet);
          if (!isMfaAssuranceFresh(actorSnapshot.authAssurance, actorSnapshot.mfaVerifiedAt)) {
            throw new CanonicalApiException(
              403,
              'MFA_FRESH_AUTH_REQUIRED',
              'Vui lòng xác thực lại hai yếu tố'
            );
          }
        }
        await authorizeTarget(tx, grants, merchantId, intent.shop_id, intent.warehouse_id);
        // Authorized first: a denied caller is answered 403 (and audited) whatever its token.
        const sealed = { ...intent, token: credentialToken(request.credential) };
        const key_hash = keyHash(request.key);
        const prior = await findPrior(tx, merchantId, key_hash);
        // An accepted command stays replayable even when the consumer is down (D1).
        if (prior) {
          const legacy = legacyFingerprint(request, sealed);
          const legacyPrint = legacy && this.fingerprint(merchantId, legacy);
          return replay(prior, this.fingerprint(merchantId, sealed), legacyPrint);
        }
        if (request.replay_only) aliasTooLong();
        if (!this.queue.canService(intent.carrier_code, intent.environment)) {
          throw new CanonicalApiException(
            503,
            'CARRIER_VERIFICATION_UNAVAILABLE',
            'Chưa thể kiểm tra kết nối cho môi trường này',
            true,
            'Thử lại khi dịch vụ kiểm tra kết nối hoạt động'
          );
        }
        const deps = { vault: this.vault, queue: this.queue };
        const fingerprint = this.fingerprint(merchantId, sealed);
        progress.commandStarted = true;
        return createAccount(tx, deps, caller, sealed, { key_hash, fingerprint });
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  private fingerprint(merchantId: string, intent: object) {
    return this.vault.fingerprint(merchantId, JSON.stringify(intent));
  }

  /** Denials are audited outside the rolled-back transaction, without the submitted body. */
  private async auditDenied(caller: Caller, outcome = 'FORBIDDEN') {
    try {
      await this.db.auditLog.create({
        data: {
          merchant_id: caller.merchantId,
          user_id: caller.userId,
          actor: caller.userId,
          action: 'carrier.connect.denied',
          entity_type: 'carrier_account',
          entity_id: 'connect',
          new_value: redactSensitiveData({
            correlation_id: auditCorrelationId(caller.correlationId),
            outcome,
          }) as Prisma.InputJsonObject,
        },
      });
    } catch (err) {
      log('carrier connect denial audit failed', caller.correlationId, err);
    }
  }
}

/**
 * D19: A1 (main before this slice) accepted only GHN OBSERVE and fingerprinted this body, without
 * carrier_code and permission_profile and with the alias only trimmed. An identical retry of such
 * a command must replay it; any other shape has no legacy form.
 */
function legacyFingerprint(
  request: { legacy_alias: string },
  sealed: SealIntent
): object | undefined {
  if (sealed.carrier_code !== 'GHN' || sealed.permission_profile !== 'OBSERVE') return undefined;
  return {
    alias: request.legacy_alias,
    environment: sealed.environment,
    external_account_ref: sealed.external_account_ref,
    shop_id: sealed.shop_id,
    warehouse_id: sealed.warehouse_id,
    token: sealed.token,
  };
}

/** Manual fallback for carrier connections without a live adapter. */
function partnerRequired(): never {
  throw new CanonicalApiException(
    409,
    'PARTNER_CONFIRMATION_REQUIRED',
    'Hãng này chưa được xác nhận đối tác; chưa thể lưu thông tin đăng nhập',
    false,
    'Dùng quy trình thủ công hoặc nhập tệp cho hãng này cho đến khi có xác nhận đối tác'
  );
}

import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { APP_CONFIG } from '../config.token';
import { type AppConfig, redactSensitiveData } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { listCarrierAccounts } from './list-carrier-accounts';
import { PrismaService } from '../prisma/prisma.service';
import {
  isDeadlockOrSerializationError,
  isMfaAssuranceFresh,
  RbacService,
} from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isDatabaseConnectivityError } from '../rbac/db-connectivity';
import {
  aliasTooLong,
  connectRequest,
  credentialToken,
  type ConnectRequest,
  legacyFingerprint,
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
import { assertCarrierSupport, type CarrierSupport } from './carrier-support-access';
import { auditCorrelationId } from '../audit/audit-correlation';

const RETRY = 'Thử lại sau với cùng Idempotency-Key';
/** A lost acknowledgement is also an error path, so the outcome is unknown, not "nothing saved". */
export const OUTCOME_UNKNOWN =
  'Chưa xác nhận được kết quả kết nối; hãy thử lại với cùng Idempotency-Key';
const UNAVAILABLE = 'Chưa thể kết nối tài khoản vận chuyển lúc này; chưa có gì được lưu';
const NOT_SAVED = 'Không thể xử lý yêu cầu kết nối; chưa có gì được lưu';
type Page = { page: number; page_size: number };
/** A unique-key race or a serialization failure: the retry's fresh snapshot sees the winner. */
const isRace = (err: unknown) =>
  err instanceof Prisma.PrismaClientKnownRequestError &&
  (err.code === 'P2002' ||
    err.code === 'P2034' ||
    (err.code === 'P2010' && isDeadlockOrSerializationError(err)));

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
    return this.readList(correlationId, async (tx) => {
      const grants = await this.ownerScope(tx, actor);
      return listCarrierAccounts(tx, actor.merchantId as string, grants, page);
    });
  }

  async listSupport(
    actor: ActorContext,
    page: Page,
    correlationId: string,
    support: CarrierSupport
  ) {
    return this.readList(correlationId, async (tx) => {
      const { grants, ...meta } = await assertCarrierSupport(tx, actor, support, false);
      const data = await listCarrierAccounts(tx, actor.merchantId as string, grants, page);
      return { data, meta };
    });
  }

  private async readList<T>(
    correlationId: string,
    read: (tx: Prisma.TransactionClient) => Promise<T>
  ) {
    try {
      // One snapshot for permissions, grants and rows, so a concurrent role and grant change
      // cannot be combined half-old, half-new.
      return await this.db.$transaction(read, {
        isolationLevel: 'RepeatableRead',
      });
    } catch (err) {
      if (err instanceof CanonicalApiException) throw err;
      log('carrier account list failed', correlationId, err);
      throw new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', 'Chưa tải được tài khoản', true);
    }
  }

  private async ownerScope(tx: Prisma.TransactionClient, actor: ActorContext) {
    await assertLiveSession(tx, actor);
    return loadGrants(tx, actor, new Set(await this.rbac.getActorPermissions(actor, tx)));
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

  async connect(
    actor: ActorContext,
    body: unknown,
    key: unknown,
    correlationId: string,
    support?: CarrierSupport
  ) {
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
        return await this.connectOnce(actor, caller, request, progress, support);
      } catch (err) {
        // Retried once: a second race or serialization failure is not a lost race but a fault.
        if (!isRace(err)) throw err;
        return await this.connectOnce(actor, caller, request, progress, support);
      }
    } catch (err) {
      if (err instanceof CanonicalApiException) {
        if (err.getStatus() === 403 && !support) await this.auditDenied(caller, err.code);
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
    progress: { commandStarted: boolean },
    support?: CarrierSupport
  ) {
    const { merchantId } = caller;
    return this.db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
        const grants = support
          ? (await assertCarrierSupport(tx, actor, support, true)).grants
          : await this.connectScope(tx, actor, request);
        if ('partner' in request) partnerRequired();
        const { intent } = request;
        if (support && intent.permission_profile !== 'OBSERVE') supportProfileRefused();
        await authorizeTarget(tx, grants, merchantId, intent.shop_id, intent.warehouse_id);
        // Authorized first: a denied caller is answered 403 (and audited) whatever its token.
        const sealed = { ...intent, token: credentialToken(request.credential) };
        const key_hash = keyHash(request.key);
        const prior = await findPrior(tx, merchantId, key_hash);
        // An accepted command stays replayable even when the consumer is down (D1).
        if (prior) {
          const legacy = legacyFingerprint(request, sealed);
          const legacyPrint = legacy && this.fingerprint(merchantId, legacy);
          const accepted = replay(prior, this.fingerprint(merchantId, sealed), legacyPrint);
          if (support) await assertCarrierSupport(tx, actor, support, true);
          return accepted;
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
        const accepted = await createAccount(tx, deps, { ...caller, support }, sealed, {
          key_hash,
          fingerprint,
        });
        if (support) await assertCarrierSupport(tx, actor, support, true);
        return accepted;
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  private async connectScope(
    tx: Prisma.TransactionClient,
    actor: ActorContext,
    request: ConnectRequest
  ) {
    const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
    await assertLiveSession(tx, actorSnapshot);
    const grants = await loadGrants(tx, actorSnapshot, permSet);
    if (!('partner' in request) && request.intent.permission_profile === 'ACTION') {
      await profileScope(tx, actorSnapshot, permSet);
      if (!isMfaAssuranceFresh(actorSnapshot.authAssurance, actorSnapshot.mfaVerifiedAt)) {
        throw new CanonicalApiException(
          403,
          'MFA_FRESH_AUTH_REQUIRED',
          'Vui lòng xác thực lại hai yếu tố'
        );
      }
    }
    return grants;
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

function supportProfileRefused(): never {
  throw new CanonicalApiException(
    403,
    'FORBIDDEN',
    'Chỉ kết nối quyền theo dõi khi hỗ trợ cửa hàng'
  );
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

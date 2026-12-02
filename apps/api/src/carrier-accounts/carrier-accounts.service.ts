import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { formatStructuredLog, redactSensitiveData } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { connectRequest, type ConnectRequest } from './carrier-account-input';
import {
  accountScope,
  authorizeProfile,
  authorizeTarget,
  loadGrants,
} from './carrier-account-scope';
import { createAccount, findPrior, keyHash, replay, type Caller } from './carrier-account-store';
import { CarrierVault } from './carrier-vault';
import { VerificationQueue } from './verification-queue';

const RETRY = 'Thử lại sau với cùng Idempotency-Key';
/** A lost acknowledgement is also an error path, so the outcome is unknown, not "nothing saved". */
export const OUTCOME_UNKNOWN =
  'Chưa xác nhận được kết quả kết nối; hãy thử lại với cùng Idempotency-Key';
const PAGE = { page: 1, page_size: 50 };
/** A unique-key race or a serialization failure: the retry's fresh snapshot sees the winner. */
const RACE = new Set(['P2002', 'P2034']);
const isRace = (err: unknown) =>
  err instanceof Prisma.PrismaClientKnownRequestError && RACE.has(err.code);

function log(message: string, correlationId: string, err?: unknown) {
  const error = err instanceof Error ? err.constructor.name : undefined;
  console.error(
    formatStructuredLog({
      level: 'error',
      service: 'api',
      message,
      correlationId,
      metadata: { error },
    })
  );
}

/** Connect and list carrier accounts within the caller's live grants (FEAT-CAR-02). */
@Injectable()
export class CarrierAccountsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(CarrierVault) private readonly vault: CarrierVault,
    @Inject(VerificationQueue) private readonly queue: VerificationQueue
  ) {}

  async list(actor: ActorContext, page = PAGE) {
    try {
      // One snapshot for permissions, grants and rows, so a concurrent role and grant change
      // cannot be combined half-old, half-new.
      return await this.db.$transaction((tx) => this.listInScope(tx, actor, page), {
        isolationLevel: 'RepeatableRead',
      });
    } catch (err) {
      if (err instanceof CanonicalApiException) throw err;
      throw new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', 'Chưa tải được tài khoản', true);
    }
  }

  private async listInScope(tx: Prisma.TransactionClient, actor: ActorContext, page = PAGE) {
    // Ordinary reads, no locks: a session revoked after the guard is caught on this snapshot.
    const { sessionId: id, userId: user_id } = actor;
    const session =
      id && user_id
        ? await tx.deviceSession.findFirst({
            where: { id, user_id, status: 'ACTIVE', expires_at: { gt: new Date() } },
            select: { id: true },
          })
        : null;
    if (!session) {
      throw new CanonicalApiException(
        401,
        'SESSION_INVALID',
        'Phiên đăng nhập đã hết hạn hoặc bị thu hồi',
        false,
        'LOGIN'
      );
    }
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
        created_at: true,
      },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      skip: (page.page - 1) * page.page_size,
      take: page.page_size,
    });
    return rows.map((r) => ({
      id: r.id,
      carrier_code: r.carrier_code,
      alias: r.label,
      environment: r.environment,
      permission_profile: r.permission_profile,
      scope: { shop_id: r.merchant_id, warehouse_id: r.warehouse_id },
      status: r.status,
      // CAR-04/CAR-07 own verification and health; nothing is known yet.
      health: 'UNKNOWN',
      created_at: r.created_at.toISOString(),
    }));
  }

  async connect(actor: ActorContext, body: unknown, key: unknown, correlationId: string) {
    const merchantId = actor.merchantId;
    const userId = actor.userId;
    if (!merchantId || !userId || !actor.sessionId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const caller = { merchantId, userId, correlationId };
    const request = connectRequest(body, key);
    try {
      try {
        return await this.connectOnce(actor, caller, request);
      } catch (err) {
        // Retried once: a second race or serialization failure is not a lost race but a fault.
        if (!isRace(err)) throw err;
        return await this.connectOnce(actor, caller, request);
      }
    } catch (err) {
      if (err instanceof CanonicalApiException) {
        if (err.getStatus() === 403) await this.auditDenied(caller);
        throw err;
      }
      // Never log the error itself: driver messages can echo query arguments.
      log('carrier connect failed', correlationId, err);
      throw new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', OUTCOME_UNKNOWN, true, RETRY);
    }
  }

  /** One RepeatableRead attempt: tenant lock, live permissions and grants, then the write. */
  private connectOnce(actor: ActorContext, caller: Caller, request: ConnectRequest) {
    const { merchantId } = caller;
    return this.db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
        const { permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
        const grants = await loadGrants(tx, actor, permSet);
        if ('partner' in request) partnerRequired();
        const { intent } = request;
        authorizeProfile(permSet, intent.permission_profile);
        await authorizeTarget(tx, grants, merchantId, intent.shop_id, intent.warehouse_id);
        const key_hash = keyHash(request.key);
        const prior = await findPrior(tx, merchantId, key_hash);
        // An accepted command stays replayable even when the consumer is down (D1).
        if (prior) return replay(prior, this.fingerprint(merchantId, intent));
        if (!this.queue.canService(intent.environment)) {
          throw new CanonicalApiException(
            503,
            'CARRIER_VERIFICATION_UNAVAILABLE',
            'Chưa thể kiểm tra kết nối cho môi trường này',
            true,
            'Thử lại khi dịch vụ kiểm tra kết nối hoạt động'
          );
        }
        const deps = { vault: this.vault, queue: this.queue };
        const fingerprint = this.fingerprint(merchantId, intent);
        return createAccount(tx, deps, caller, intent, { key_hash, fingerprint });
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  private fingerprint(merchantId: string, intent: object) {
    return this.vault.fingerprint(merchantId, JSON.stringify(intent));
  }

  /** Denials are audited outside the rolled-back transaction, without the submitted body. */
  private async auditDenied(caller: Caller) {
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
            correlation_id: caller.correlationId,
            outcome: 'FORBIDDEN',
          }) as Prisma.InputJsonObject,
        },
      });
    } catch (err) {
      log('carrier connect denial audit failed', caller.correlationId, err);
    }
  }
}

/** OI-001/002: Viettel Post and J&T stay manual until partner confirmation (AC-08). */
function partnerRequired(): never {
  throw new CanonicalApiException(
    409,
    'PARTNER_CONFIRMATION_REQUIRED',
    'Hãng này chưa được xác nhận đối tác; chưa thể lưu thông tin đăng nhập',
    false,
    'Dùng quy trình thủ công hoặc nhập tệp cho hãng này cho đến khi có xác nhận đối tác'
  );
}

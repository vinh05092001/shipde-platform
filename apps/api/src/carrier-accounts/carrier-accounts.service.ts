import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { accountStatuses } from '../carrier-health/call-stats';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isDatabaseConnectivityError } from '../rbac/db-connectivity';
import { connectRequest } from './carrier-account-input';
import { accountScope, authorizeTarget, loadGrants } from './carrier-account-scope';
import { createAccount, findPrior, keyHash, replay } from './carrier-account-store';
import { CarrierVault } from './carrier-vault';
import { VerificationQueue } from './verification-queue';
import { auditCorrelationId } from '../audit/audit-correlation';

const RETRY = 'Thử lại sau với cùng Idempotency-Key';
/** A lost acknowledgement is also an error path, so the outcome is unknown, not "nothing saved". */
export const OUTCOME_UNKNOWN =
  'Chưa xác nhận được kết quả kết nối; hãy thử lại với cùng Idempotency-Key';
const UNAVAILABLE = 'Chưa thể kết nối tài khoản vận chuyển lúc này; chưa có gì được lưu';
const NOT_SAVED = 'Không thể xử lý yêu cầu kết nối; chưa có gì được lưu';
const PAGE = { page: 1, page_size: 50 };

/** Connect (FEAT-CAR-02 A1) and list GHN accounts within the caller's live grants. */
@Injectable()
export class CarrierAccountsService {
  private readonly logger = new Logger(CarrierAccountsService.name);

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
    const intent = request.intent;
    const key_hash = keyHash(request.key);
    // Set once the write may start: only then can a failure hide a committed command.
    let commandStarted = false;
    try {
      return await this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
          const { permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
          const grants = await loadGrants(tx, actor, permSet);
          await authorizeTarget(tx, grants, merchantId, intent.shop_id, intent.warehouse_id);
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
          commandStarted = true;
          return createAccount(tx, deps, caller, intent, { key_hash, fingerprint });
        },
        { isolationLevel: 'ReadCommitted' }
      );
    } catch (err) {
      if (err instanceof CanonicalApiException) {
        if (err.getStatus() === 403) await this.auditDenied(caller);
        throw err;
      }
      // Never log the error itself: driver messages can echo query arguments.
      this.logger.warn(`carrier connect failed correlation_id=${correlationId}`);
      if (commandStarted) {
        throw new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', OUTCOME_UNKNOWN, true, RETRY);
      }
      // Failed before the write (e.g. the authorization read), so nothing was saved (FEAT-RBAC-01-F1).
      if (isDatabaseConnectivityError(err)) {
        throw new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', UNAVAILABLE, true);
      }
      throw new CanonicalApiException(500, 'INTERNAL_ERROR', NOT_SAVED);
    }
  }

  private fingerprint(merchantId: string, intent: object) {
    return this.vault.fingerprint(merchantId, JSON.stringify(intent));
  }

  /** Denials are audited outside the rolled-back transaction, without the submitted body. */
  private async auditDenied(caller: { merchantId: string; userId: string; correlationId: string }) {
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
            outcome: 'FORBIDDEN',
          }) as Prisma.InputJsonObject,
        },
      });
    } catch {
      this.logger.warn(
        `carrier connect denial audit failed correlation_id=${caller.correlationId}`
      );
    }
  }
}

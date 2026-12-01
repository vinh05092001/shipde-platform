import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { connectInput, idempotencyKey } from './carrier-account-input';
import { accountScope, authorizeTarget, loadGrants } from './carrier-account-scope';
import { createAccount, findReplay, keyHash } from './carrier-account-store';
import { CarrierVault } from './carrier-vault';
import { VerificationQueue } from './verification-queue';

const RETRY = 'Thử lại sau với cùng Idempotency-Key';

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

  async list(actor: ActorContext, page: { page: number; page_size: number }) {
    try {
      return await this.listInScope(actor, page);
    } catch (err) {
      if (err instanceof CanonicalApiException) throw err;
      throw new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', 'Chưa tải được tài khoản', true);
    }
  }

  private async listInScope(actor: ActorContext, page: { page: number; page_size: number }) {
    const permissions = new Set(await this.rbac.getActorPermissions(actor));
    const grants = await loadGrants(this.db, actor, permissions);
    const rows = await this.db.carrierAccount.findMany({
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
    const key_hash = keyHash(idempotencyKey(key));
    const intent = connectInput(body);
    try {
      return await this.db.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
          const { permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
          const grants = await loadGrants(tx, actor, permSet);
          await authorizeTarget(tx, grants, merchantId, intent.shop_id, intent.warehouse_id);
          const fingerprint = this.vault.fingerprint(merchantId, JSON.stringify(intent));
          const replay = await findReplay(tx, merchantId, key_hash, fingerprint);
          if (replay) return replay;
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
      throw new CanonicalApiException(
        503,
        'SERVICE_UNAVAILABLE',
        'Chưa lưu được kết nối, không có thay đổi nào được ghi',
        true,
        RETRY
      );
    }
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
            correlation_id: caller.correlationId,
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

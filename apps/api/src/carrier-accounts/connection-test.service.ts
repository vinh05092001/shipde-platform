import { performance } from 'node:perf_hooks';
import { openCarrierToken } from '../ghn/ghn-partner';
import type { GhnPartnerSettings } from '@shipde/config';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { APP_CONFIG } from '../config.token';
import { type AppConfig, redactSensitiveData } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { accountScope, loadGrants } from './carrier-account-scope';
import { keyHash } from './carrier-account-store';
import {
  CARRIER_PROBE,
  type CarrierProbes,
  accountProbe,
  type ProbeRun,
  probeOnce,
  testableCarriers,
} from './carrier-probe';
import { CarrierVault } from './carrier-vault';
import { recordProbeEvidence } from './connection-evidence';
import {
  idempotencyConflict,
  type Prepared,
  type Replayed,
  testInput,
  view,
} from './connection-test-input';
import { readConnectResult } from './connect-result';
import { auditCorrelationId } from '../audit/audit-correlation';

/** D5: one new test per account in this window; a replay of the same key is never limited. */
export const COOLDOWN_MS = 30_000;
export const PROBE_TIMEOUT_MS = 5_000;
const UNAVAILABLE = 'Chưa thể kiểm tra kết nối cho môi trường này';
const NOT_RECORDED = 'Chưa ghi nhận được kết quả kiểm tra; hãy thử lại với cùng Idempotency-Key';
const ROW = {
  id: true,
  account_id: true,
  operation: true,
  status: true,
  account_status: true,
  checked_at: true,
  latency_ms: true,
  error_code: true,
  capabilities: true,
} as const;

type Caller = { merchantId: string; userId: string; correlationId: string };
type Input = { id: string; key: string };

const isUniqueViolation = (err: unknown) => (err as { code?: unknown } | null)?.code === 'P2002';

/** FEAT-CAR-04 A1: authenticate a connected carrier account and record what its carrier verified. */
@Injectable()
export class ConnectionTestService {
  private readonly logger = new Logger(ConnectionTestService.name);

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(CarrierVault) private readonly vault: CarrierVault,
    @Inject(CARRIER_PROBE) private readonly probe: CarrierProbes,
    @Inject(CapabilityRegistry) private readonly capabilities: CapabilityRegistry,
    @Inject(APP_CONFIG)
    private readonly config: Pick<AppConfig, 'CARRIER_MODE'> & GhnPartnerSettings = {
      CARRIER_MODE: 'disabled',
    }
  ) {}

  async test(actor: ActorContext, id: string, key: unknown, correlationId: string) {
    const { merchantId, userId } = actor;
    if (!merchantId || !userId || !actor.sessionId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const caller = { merchantId, userId, correlationId };
    const input = testInput(id, key);
    let prepared: Prepared | Replayed;
    try {
      prepared = await this.begin(actor, input).catch((err: unknown) => {
        if (!isUniqueViolation(err)) throw err;
        // Another account's request took this key first; re-read it as a replay or a conflict.
        return this.begin(actor, input);
      });
    } catch (caught) {
      const err = isUniqueViolation(caught) ? idempotencyConflict() : caught;
      if (err instanceof CanonicalApiException) {
        if ([403, 404].includes(err.getStatus())) await this.auditDenied(caller, err.code);
        throw err;
      }
      this.logger.warn(`carrier test failed correlation_id=${correlationId}`);
      throw new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', NOT_RECORDED, true);
    }
    if ('row' in prepared) return view(prepared.row, prepared.account_status);
    return this.run(caller, prepared);
  }

  connectResult(actor: ActorContext, accountId: string, commandId: string) {
    return readConnectResult(this.db, this.rbac, actor, accountId, commandId);
  }

  private begin(actor: ActorContext, input: Input) {
    return this.db.$transaction((tx) => this.prepare(tx, actor, input), {
      isolationLevel: 'ReadCommitted',
    });
  }

  /** Authorizes, locks the account and either replays the key or writes a PENDING request. */
  private async prepare(
    tx: Prisma.TransactionClient,
    actor: ActorContext,
    input: Input
  ): Promise<Prepared | Replayed> {
    const merchant_id = actor.merchantId as string;
    const { permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
    const grants = await loadGrants(tx, actor, permSet);
    await tx.$queryRaw`SELECT id FROM carrier_accounts WHERE merchant_id = ${merchant_id}::uuid AND id = ${input.id}::uuid FOR UPDATE`;
    const account = await tx.carrierAccount.findFirst({
      where: {
        AND: [
          {
            merchant_id,
            id: input.id,
            // GHN, J&T and GHTK as wired on the probe (FEAT-CAR-11); Viettel Post in live mode.
            carrier_code: {
              in: [
                ...testableCarriers(this.probe),
                ...(this.config.CARRIER_MODE === 'live' ? (['VIETTEL_POST'] as const) : []),
              ],
            },
            environment: { not: null },
          },
          accountScope(grants),
        ],
      },
      select: {
        id: true,
        status: true,
        environment: true,
        carrier_code: true,
        external_account_ref: true,
        encrypted_credentials: true,
      },
    });
    // Foreign, missing and out-of-scope accounts are indistinguishable.
    if (!account) {
      throw new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy tài khoản hãng vận chuyển');
    }
    const key_hash = keyHash(input.key);
    const prior = await tx.carrierTestRequest.findUnique({
      where: { merchant_id_key_hash: { merchant_id, key_hash } },
      select: ROW,
    });
    // The fingerprint binds tenant, operation and account (D6); the receipt holds the latter two,
    // so a replay is matched without the vault and reports the state recorded with its outcome.
    if (prior) {
      if (prior.operation !== 'TEST' || prior.account_id !== account.id)
        throw idempotencyConflict();
      return { row: prior, account_status: prior.account_status ?? account.status };
    }
    if (account.status !== 'TESTING' && account.status !== 'ACTIVE') {
      throw new CanonicalApiException(
        409,
        'CARRIER_ACCOUNT_STATE_CONFLICT',
        'Trạng thái tài khoản không cho phép kiểm tra kết nối',
        false,
        'Cập nhật thông tin xác thực trước khi kiểm tra lại'
      );
    }
    if (account.carrier_code === 'JT' && this.probe.jtCertificationPending) {
      throw new CanonicalApiException(
        503,
        'CARRIER_VERIFICATION_UNAVAILABLE',
        'J&T đang chờ chứng nhận doanh nghiệp (enterprise certification pending)',
        false
      );
    }
    const probe = accountProbe(this.probe, account.carrier_code);
    if (!probe?.canProbe(account.environment as string, account.carrier_code)) {
      throw new CanonicalApiException(
        503,
        'CARRIER_VERIFICATION_UNAVAILABLE',
        probe?.configurationError ?? UNAVAILABLE,
        true
      );
    }
    await this.cooldown(tx, merchant_id, account.id);
    const version = await tx.carrierCredentialVersion.findFirst({
      where: {
        merchant_id,
        account_id: account.id,
        id: account.encrypted_credentials,
        ...(account.carrier_code === 'JT' && {
          status: 'CURRENT',
          OR: [{ expires_at: null }, { expires_at: { gt: new Date() } }],
        }),
      },
      select: { id: true, version: true, ciphertext: true },
    });
    if (!version) {
      throw new CanonicalApiException(503, 'CARRIER_VERIFICATION_UNAVAILABLE', UNAVAILABLE, true);
    }
    const fingerprint = this.vault.fingerprint(merchant_id, JSON.stringify(['TEST', account.id]));
    const request = await tx.carrierTestRequest.create({
      data: {
        merchant_id,
        account_id: account.id,
        version: version.version,
        key_hash,
        fingerprint,
        operation: 'TEST',
      },
      select: { id: true },
    });
    return { request: request.id, account, version, probe };
  }

  private async cooldown(tx: Prisma.TransactionClient, merchant_id: string, account_id: string) {
    const last = await tx.carrierTestRequest.findFirst({
      where: { merchant_id, account_id, operation: 'TEST' },
      orderBy: { created_at: 'desc' },
      select: { created_at: true },
    });
    const wait = last ? last.created_at.getTime() + COOLDOWN_MS - Date.now() : 0;
    if (wait > 0) {
      throw new CanonicalApiException(
        429,
        'CARRIER_TEST_RATE_LIMITED',
        'Tài khoản vừa được kiểm tra; vui lòng chờ trước khi thử lại',
        true,
        undefined,
        undefined,
        Math.ceil(wait / 1000)
      );
    }
  }

  /** The provider call runs outside any transaction; only its classified outcome is stored. */
  private async run(caller: Caller, p: Prepared) {
    const started = performance.now();
    const address = {
      merchant_id: caller.merchantId,
      account_id: p.account.id,
      version_id: p.version.id,
    };
    const probed = await probeOnce(
      p.probe,
      () =>
        openCarrierToken(
          this.vault,
          address,
          p.version.ciphertext,
          p.account.carrier_code,
          p.account.environment ?? '',
          this.config
        ),
      {
        environment: p.account.environment as string,
        carrierCode: p.account.carrier_code,
        shopId: p.account.external_account_ref ?? undefined,
      },
      p.account.external_account_ref ?? '',
      PROBE_TIMEOUT_MS
    );
    const latency_ms = Math.round(performance.now() - started);
    try {
      return await this.db.$transaction((tx) => this.record(tx, caller, p, probed, latency_ms));
    } catch {
      this.logger.warn(`carrier test record failed correlation_id=${caller.correlationId}`);
      throw new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', NOT_RECORDED, true);
    }
  }

  private async record(
    tx: Prisma.TransactionClient,
    caller: Caller,
    p: Prepared,
    { result, ran }: ProbeRun,
    latency_ms: number
  ) {
    const merchant_id = caller.merchantId;
    const { next, ...outcome } = result;
    // Lock the account first (as prepare does) so the environment read below holds until commit.
    await tx.$queryRaw`SELECT id FROM carrier_accounts WHERE merchant_id = ${merchant_id}::uuid AND id = ${p.account.id}::uuid FOR UPDATE`;
    // Only TESTING moves, and only while the tested credential version is still current.
    if (next && p.account.status === 'TESTING') {
      await tx.carrierAccount.updateMany({
        where: {
          merchant_id,
          id: p.account.id,
          status: 'TESTING',
          encrypted_credentials: p.version.id,
        },
        data: { status: next },
      });
    }
    const account = await tx.carrierAccount.findFirstOrThrow({
      where: { merchant_id, id: p.account.id },
      select: { status: true, environment: true, encrypted_credentials: true },
    });
    const checked_at = new Date();
    const row = await tx.carrierTestRequest.update({
      where: { id: p.request, merchant_id, status: 'PENDING' },
      data: { ...outcome, latency_ms, checked_at, account_status: account.status },
      select: ROW,
    });
    // FEAT-CAR-06 A2 (D8): evidence commits with the result, only from a probe that ran, for the
    // probed environment and while the tested credential is still current (CAR-04 D9.4).
    if (
      ran &&
      account.environment === p.account.environment &&
      account.encrypted_credentials === p.version.id
    ) {
      const target = { merchant_id, account_id: p.account.id, environment: account.environment };
      await recordProbeEvidence(
        this.capabilities,
        tx,
        target,
        row.id,
        checked_at,
        result,
        p.account.carrier_code
      );
    }
    await tx.auditLog.create({
      data: {
        merchant_id,
        user_id: caller.userId,
        actor: caller.userId,
        action: 'carrier.test.completed',
        entity_type: 'carrier_account',
        entity_id: p.account.id,
        new_value: redactSensitiveData({
          correlation_id: auditCorrelationId(caller.correlationId),
          command_id: row.id,
          ...outcome,
          latency_ms,
          account_status: account.status,
        }) as Prisma.InputJsonObject,
      },
    });
    return view(row, account.status);
  }

  /** Denials are audited outside the rolled-back transaction, without the requested ID. */
  private async auditDenied(caller: Caller, outcome: string) {
    try {
      await this.db.auditLog.create({
        data: {
          merchant_id: caller.merchantId,
          user_id: caller.userId,
          actor: caller.userId,
          action: 'carrier.test.denied',
          entity_type: 'carrier_account',
          entity_id: 'test',
          new_value: { correlation_id: auditCorrelationId(caller.correlationId), outcome },
        },
      });
    } catch {
      this.logger.warn(`carrier test denial audit failed correlation_id=${caller.correlationId}`);
    }
  }
}

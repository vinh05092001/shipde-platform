import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type SettlementThresholdVersion } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import type { SettlementThreshold } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import {
  invalid,
  MAX_THRESHOLD_VND,
  type ListInput,
  type ThresholdInput,
} from './settlement-threshold-input';
import {
  authorizeThresholdReader,
  authorizeThresholdWriter,
  type ThresholdScope,
} from './settlement-threshold-scope';

type Authorize = typeof authorizeThresholdWriter;

/** D5: the same grants as the other settlement and rate policies (FEAT-SET-01, FEAT-CLP-01). */
export const VIEW_PERMISSION = 'reconciliation:view_contract_rates';
export const AUTHOR_PERMISSION = 'reconciliation:author_rate_policy';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const isUuid = (value: string) => UUID.test(value);

/** D7: a client-chosen correlation id enters the audit trail only when it is a UUID. */
export const auditCorrelation = (correlationId: string) =>
  UUID.test(correlationId) ? correlationId.toLowerCase() : null;

const STATUSES = new Set<SettlementThreshold['status']>(['DRAFT', 'APPROVED']);

/** A stored status outside the contract means a corrupt row: fail closed, like `vnd` (D10). */
function status(value: string): SettlementThreshold['status'] {
  if (!STATUSES.has(value as SettlementThreshold['status'])) {
    throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Dữ liệu ngưỡng không hợp lệ', false);
  }
  return value as SettlementThreshold['status'];
}

const isKnown = (err: unknown, code: string) =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === code;

/** PostgreSQL serialization_failure and deadlock_detected: the transaction may be retried. */
const RETRYABLE_SQLSTATE = new Set(['40001', '40P01']);

/**
 * A transaction conflict, whether Prisma reports it as P2034 or, for the raw `FOR NO KEY UPDATE`
 * account lock, as P2010 carrying the PostgreSQL SQLSTATE in `meta.code` (D5: retryable 503).
 */
export function isTransactionConflict(err: unknown): boolean {
  if (isKnown(err, 'P2034')) return true;
  if (!isKnown(err, 'P2010')) return false;
  const sqlState = (err as Prisma.PrismaClientKnownRequestError).meta?.code;
  return typeof sqlState === 'string' && RETRYABLE_SQLSTATE.has(sqlState);
}

/**
 * BIGINT to number only inside the range the CHECK constraint allows; anything else means the
 * stored row is corrupt, so the read fails closed (non-retryable 500) instead of rounding money.
 */
export function vnd(value: bigint): number {
  if (value < 0n || value > BigInt(MAX_THRESHOLD_VND)) {
    throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Dữ liệu ngưỡng không hợp lệ', false);
  }
  return Number(value);
}

export function toThreshold(row: SettlementThresholdVersion): SettlementThreshold {
  return {
    id: row.id,
    carrier_account_id: row.carrier_account_id,
    version: row.version,
    status: status(row.status),
    minimum_remittance_vnd: vnd(row.minimum_remittance_vnd),
    source_reference: row.source_reference,
    effective_from: row.effective_from.toISOString().slice(0, 10),
    created_by: row.created_by,
    created_at: row.created_at.toISOString(),
    approved_by: row.approved_by,
    approved_at: row.approved_at?.toISOString() ?? null,
  };
}

/** FEAT-SET-02 A1: tenant-owned DRAFT minimum remittance thresholds per carrier account. */
@Injectable()
export class SettlementThresholdsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * Runs `work` in one RepeatableRead snapshot after the permission and grant check (D5). A
   * serialization failure is a retryable 503, never a half-authorized answer.
   */
  private async inScope<T>(
    authorize: Authorize,
    actor: ActorContext,
    permission: string,
    work: (tx: Prisma.TransactionClient, scope: ThresholdScope) => Promise<T>
  ): Promise<T> {
    try {
      return await this.db.$transaction(
        async (tx) => work(tx, await authorize(tx, this.rbac, actor, permission)),
        { isolationLevel: 'RepeatableRead' }
      );
    } catch (err) {
      if (isTransactionConflict(err)) {
        throw new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', 'Hệ thống đang bận', true);
      }
      throw err;
    }
  }

  /** D2: appends the next version; one retry in a fresh snapshot on a version collision, then 409. */
  async create(actor: ActorContext, input: ThresholdInput, correlationId: string) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.inScope(authorizeThresholdWriter, actor, AUTHOR_PERMISSION, (tx, s) =>
          this.append(tx, s, input, correlationId)
        );
      } catch (err) {
        if (!isKnown(err, 'P2002')) throw err;
        if (attempt === 1) continue;
        throw new CanonicalApiException(
          409,
          'CONFLICT',
          'Phiên bản vừa được tạo, hãy thử lại',
          true
        );
      }
    }
  }

  private async append(
    tx: Prisma.TransactionClient,
    scope: ThresholdScope,
    input: ThresholdInput,
    correlationId: string
  ) {
    const { merchantId, userId } = scope;
    // D6: a foreign, missing or out-of-grant account gives the same answer, decided by a plain
    // read before any lock, so an id outside the grants never takes or waits on a row lock.
    const granted = await tx.carrierAccount.findFirst({
      where: { AND: [{ id: input.carrier_account_id }, scope.accounts] },
      select: { id: true },
    });
    if (!granted) invalid('carrier_account_id', 'NOT_FOUND');
    // Serialises numbering per account. Under RepeatableRead a row changed since the grant read
    // fails with a serialization error (503), so the grant decision still holds for the locked row.
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM carrier_accounts
      WHERE id = ${granted.id}::uuid AND merchant_id = ${merchantId}::uuid
      FOR NO KEY UPDATE`;
    if (locked.length === 0) invalid('carrier_account_id', 'NOT_FOUND');
    const last = await tx.settlementThresholdVersion.findFirst({
      where: { merchant_id: merchantId, carrier_account_id: input.carrier_account_id },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const row = await tx.settlementThresholdVersion.create({
      data: {
        ...input,
        minimum_remittance_vnd: BigInt(input.minimum_remittance_vnd),
        merchant_id: merchantId,
        version: (last?.version ?? 0) + 1,
        status: 'DRAFT',
        created_by: userId,
      },
    });
    // D7: the free-text source reference stays out of the audit trail, and a client-chosen
    // correlation id is kept only when it is a UUID (it could otherwise carry personal data).
    const correlation = auditCorrelation(correlationId);
    const metadata = {
      correlation_id: correlation,
      carrier_account_id: row.carrier_account_id,
      version: row.version,
      status: row.status,
      minimum_remittance_vnd: input.minimum_remittance_vnd,
      effective_from: row.effective_from.toISOString().slice(0, 10),
    };
    await tx.auditLog.create({
      data: {
        merchant_id: merchantId,
        user_id: userId,
        actor: userId,
        action: 'settlement_threshold.draft_created',
        entity_type: 'settlement_threshold',
        entity_id: row.id,
        new_value: redactSensitiveData(metadata) as Prisma.InputJsonObject,
        reason: correlation ? `correlation_id:${correlation}` : null,
      },
    });
    return toThreshold(row);
  }

  /** Only versions of carrier accounts inside the caller's grants are listed (D5). */
  async list(actor: ActorContext, q: ListInput) {
    return this.inScope(authorizeThresholdReader, actor, VIEW_PERMISSION, async (tx, scope) => {
      const rows = await tx.settlementThresholdVersion.findMany({
        where: {
          merchant_id: scope.merchantId,
          carrier_account: scope.accounts,
          ...(q.carrier_account_id && { carrier_account_id: q.carrier_account_id }),
        },
        orderBy: [{ carrier_account_id: 'asc' }, { version: 'desc' }, { id: 'asc' }],
        skip: (q.page - 1) * q.page_size,
        take: q.page_size,
      });
      return rows.map(toThreshold);
    });
  }
}

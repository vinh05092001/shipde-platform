import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type SettlementPolicyVersion } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import type { SettlementPolicy } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { invalid, isUuid, type ListInput, type PolicyInput } from './settlement-policy-input';
import { auditCorrelationId } from './settlement-policy-review-input';
import {
  authorizePolicyReader,
  authorizePolicyWriter,
  type PolicyScope,
} from './settlement-policy-scope';

type Authorize = typeof authorizePolicyReader;

/** D5: viewing uses the contract-rate grant; authoring a draft uses the rate/policy author grant. */
export const VIEW_PERMISSION = 'reconciliation:view_contract_rates';
export const AUTHOR_PERMISSION = 'reconciliation:author_rate_policy';

const isKnown = (err: unknown, code: string) =>
  err instanceof Prisma.PrismaClientKnownRequestError && err.code === code;

function notFound(): never {
  throw new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy chính sách đối soát');
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const timestamp = (d: Date | null) => (d ? d.toISOString() : null);

export function toPolicy(row: SettlementPolicyVersion): SettlementPolicy {
  return {
    id: row.id,
    carrier_account_id: row.carrier_account_id,
    version: row.version,
    status: row.status as SettlementPolicy['status'],
    eligibility_days_after_delivery: row.eligibility_days_after_delivery,
    batch_weekdays: row.batch_weekdays,
    batch_cutoff_time: row.batch_cutoff_time,
    transfer_lag_business_days: row.transfer_lag_business_days,
    holidays: row.holidays.map(day),
    source_reference: row.source_reference,
    effective_from: day(row.effective_from),
    effective_to: row.effective_to ? day(row.effective_to) : null,
    created_by: row.created_by,
    created_at: row.created_at.toISOString(),
    submitted_by: row.submitted_by,
    submitted_at: timestamp(row.submitted_at),
    reviewed_by: row.reviewed_by,
    reviewed_at: timestamp(row.reviewed_at),
    review_note: row.review_note,
  };
}

/** FEAT-SET-01 A1: tenant-owned settlement policy versions per carrier account (A2 reviews them). */
@Injectable()
export class SettlementPoliciesService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * Runs `work` in one RepeatableRead snapshot after the permission and grant check (D5): locking
   * for the create, ordinary reads for list and get. A serialization failure is a retryable 503,
   * never a half-authorized answer.
   */
  private async inScope<T>(
    authorize: Authorize,
    actor: ActorContext,
    permission: string,
    work: (tx: Prisma.TransactionClient, scope: PolicyScope) => Promise<T>
  ): Promise<T> {
    try {
      return await this.db.$transaction(
        async (tx) => work(tx, await authorize(tx, this.rbac, actor, permission)),
        { isolationLevel: 'RepeatableRead' }
      );
    } catch (err) {
      if (isKnown(err, 'P2034')) {
        throw new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', 'Hệ thống đang bận', true);
      }
      throw err;
    }
  }

  /**
   * Appends the next version for the carrier account with its audit row. The account is checked
   * against the caller's tenant and grants before its row is locked (D2, D5). A version collision with a concurrent
   * create is retried once in a fresh snapshot, then answered 409.
   */
  async create(actor: ActorContext, input: PolicyInput, correlationId: string) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await this.inScope(authorizePolicyWriter, actor, AUTHOR_PERMISSION, (tx, scope) =>
          this.append(tx, scope, input, correlationId)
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
    scope: PolicyScope,
    input: PolicyInput,
    correlationId: string
  ) {
    const { merchantId, userId } = scope;
    // A2: a client-chosen correlation id (it may be a phone number) never reaches the audit row.
    const correlation = auditCorrelationId(correlationId);
    // D6: a foreign, missing or out-of-grant account gives the same answer, decided by a plain
    // read before any lock, so an id outside the grants never takes or waits on a row lock.
    const granted = await tx.carrierAccount.findFirst({
      where: { AND: [{ id: input.carrier_account_id }, scope.accounts] },
      select: { id: true },
    });
    if (!granted) invalid('carrier_account_id', 'NOT_FOUND');
    // Serialises numbering. Under RepeatableRead a row changed since the grant read fails with a
    // serialization error (503), so the grant decision still holds for the locked row.
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM carrier_accounts
      WHERE id = ${granted.id}::uuid AND merchant_id = ${merchantId}::uuid
      FOR NO KEY UPDATE`;
    if (locked.length === 0) invalid('carrier_account_id', 'NOT_FOUND');
    const last = await tx.settlementPolicyVersion.findFirst({
      where: { merchant_id: merchantId, carrier_account_id: input.carrier_account_id },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const row = await tx.settlementPolicyVersion.create({
      data: {
        ...input,
        merchant_id: merchantId,
        version: (last?.version ?? 0) + 1,
        status: 'DRAFT',
        created_by: userId,
      },
    });
    // D7: the free-text source reference stays out of the audit trail.
    const metadata = {
      correlation_id: correlation,
      carrier_account_id: row.carrier_account_id,
      version: row.version,
      status: row.status,
      eligibility_days_after_delivery: row.eligibility_days_after_delivery,
      batch_weekdays: row.batch_weekdays,
      batch_cutoff_time: row.batch_cutoff_time,
      transfer_lag_business_days: row.transfer_lag_business_days,
      holiday_count: row.holidays.length,
      effective_from: day(row.effective_from),
      effective_to: row.effective_to ? day(row.effective_to) : null,
    };
    await tx.auditLog.create({
      data: {
        merchant_id: merchantId,
        user_id: userId,
        actor: userId,
        action: 'settlement_policy.draft_created',
        entity_type: 'settlement_policy',
        entity_id: row.id,
        new_value: redactSensitiveData(metadata) as Prisma.InputJsonObject,
        reason: correlation && `correlation_id:${correlation}`,
      },
    });
    return toPolicy(row);
  }

  /** Only versions of carrier accounts inside the caller's grants are listed (D5). */
  async list(actor: ActorContext, q: ListInput) {
    return this.inScope(authorizePolicyReader, actor, VIEW_PERMISSION, async (tx, scope) => {
      const rows = await tx.settlementPolicyVersion.findMany({
        where: {
          merchant_id: scope.merchantId,
          carrier_account: scope.accounts,
          ...(q.carrier_account_id && { carrier_account_id: q.carrier_account_id }),
        },
        orderBy: [{ carrier_account_id: 'asc' }, { version: 'desc' }, { id: 'asc' }],
        skip: (q.page - 1) * q.page_size,
        take: q.page_size,
      });
      return rows.map(toPolicy);
    });
  }

  /** A foreign, out-of-grant, missing or malformed id is the same 404. */
  async get(actor: ActorContext, id: string) {
    const row = await this.inScope(authorizePolicyReader, actor, VIEW_PERMISSION, (tx, scope) =>
      isUuid(id)
        ? tx.settlementPolicyVersion.findFirst({
            where: {
              id: id.toLowerCase(),
              merchant_id: scope.merchantId,
              carrier_account: scope.accounts,
            },
          })
        : Promise.resolve(null)
    );
    return row ? toPolicy(row) : notFound();
  }
}

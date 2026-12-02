import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type SettlementPolicyVersion } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import type { SettlementPolicy } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { invalid, isUuid, type ListInput, type PolicyInput } from './settlement-policy-input';

export interface PolicyActor {
  merchantId: string;
  userId: string;
}

function notFound(): never {
  throw new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy chính sách đối soát');
}

const day = (d: Date) => d.toISOString().slice(0, 10);

export function toPolicy(row: SettlementPolicyVersion): SettlementPolicy {
  return {
    id: row.id,
    carrier_account_id: row.carrier_account_id,
    version: row.version,
    status: 'DRAFT',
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
  };
}

/** FEAT-SET-01 A1: tenant-owned DRAFT settlement policy versions per carrier account. */
@Injectable()
export class SettlementPoliciesService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  /**
   * Appends the next version for the carrier account with its audit row. The account row is
   * locked inside the session tenant, which both proves ownership and serialises numbering (D2).
   */
  async create(actor: PolicyActor, input: PolicyInput, correlationId: string) {
    const { merchantId, userId } = actor;
    try {
      return await this.db.$transaction(async (tx) => {
        const account = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM carrier_accounts
          WHERE id = ${input.carrier_account_id}::uuid AND merchant_id = ${merchantId}::uuid
          FOR NO KEY UPDATE`;
        // D6: a foreign and a missing account give the same answer.
        if (account.length === 0) invalid('carrier_account_id', 'NOT_FOUND');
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
          correlation_id: correlationId,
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
            reason: `correlation_id:${correlationId}`,
          },
        });
        return toPolicy(row);
      });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new CanonicalApiException(
          409,
          'CONFLICT',
          'Phiên bản vừa được tạo, hãy thử lại',
          true
        );
      }
      throw err;
    }
  }

  async list(merchantId: string, q: ListInput) {
    const rows = await this.db.settlementPolicyVersion.findMany({
      where: {
        merchant_id: merchantId,
        ...(q.carrier_account_id && { carrier_account_id: q.carrier_account_id }),
      },
      orderBy: [{ carrier_account_id: 'asc' }, { version: 'desc' }, { id: 'asc' }],
      skip: (q.page - 1) * q.page_size,
      take: q.page_size,
    });
    return rows.map(toPolicy);
  }

  /** A foreign, missing or malformed id is the same 404. */
  async get(merchantId: string, id: string) {
    if (!isUuid(id)) notFound();
    const row = await this.db.settlementPolicyVersion.findFirst({
      where: { id: id.toLowerCase(), merchant_id: merchantId },
    });
    return row ? toPolicy(row) : notFound();
  }
}

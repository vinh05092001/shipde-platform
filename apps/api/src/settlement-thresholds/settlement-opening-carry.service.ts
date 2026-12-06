import { Inject, Injectable } from '@nestjs/common';
import { Prisma, type SettlementOpeningCarry } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { loadApprovedSettlementPolicies } from '../settlement-policies/effective-settlement-policy.repository';
import { isScheduledCutoff, lockCutoffAccount } from './settlement-cutoffs';
import { APPROVE_PERMISSION } from './settlement-threshold-approval.service';
import { invalid, MAX_SOURCE_CODE_POINTS } from './settlement-threshold-input';
import {
  authorizeThresholdReader,
  authorizeThresholdWriter,
  type ThresholdScope,
} from './settlement-threshold-scope';
import {
  auditCorrelation,
  AUTHOR_PERMISSION,
  isTransactionConflict,
  isUuid,
} from './settlement-thresholds.service';

export const OPENING_CARRY_FIELDS = new Set([
  'carrier_account_id',
  'first_cutoff',
  'opening_carry_vnd',
  'source_reference',
  'supersedes_draft_id',
]);

const UTC_MINUTE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00(?:\.000)?Z$/;

function draftInput(body: unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('body');
  if (Object.keys(body).some((key) => !OPENING_CARRY_FIELDS.has(key)))
    invalid('body', 'UNKNOWN_FIELD');
  const {
    carrier_account_id,
    first_cutoff,
    opening_carry_vnd,
    source_reference,
    supersedes_draft_id,
  } = body as Record<string, unknown>;
  if (typeof carrier_account_id !== 'string' || !isUuid(carrier_account_id))
    invalid('carrier_account_id');
  if (
    supersedes_draft_id !== undefined &&
    (typeof supersedes_draft_id !== 'string' || !isUuid(supersedes_draft_id))
  )
    invalid('supersedes_draft_id');
  if (typeof first_cutoff !== 'string' || !UTC_MINUTE.test(first_cutoff)) invalid('first_cutoff');
  const cutoff = new Date(first_cutoff);
  if (
    !Number.isFinite(cutoff.getTime()) ||
    cutoff.toISOString().slice(0, 19) !== first_cutoff.slice(0, 19)
  )
    invalid('first_cutoff');
  if (
    typeof opening_carry_vnd !== 'number' ||
    !Number.isSafeInteger(opening_carry_vnd) ||
    opening_carry_vnd < 0
  )
    invalid('opening_carry_vnd');
  if (
    typeof source_reference !== 'string' ||
    !source_reference.trim() ||
    [...source_reference].length > MAX_SOURCE_CODE_POINTS ||
    /\p{Cc}/u.test(source_reference)
  )
    invalid('source_reference');
  return {
    carrier_account_id: carrier_account_id.toLowerCase(),
    first_cutoff: cutoff,
    opening_carry_vnd: BigInt(opening_carry_vnd),
    source_reference: source_reference.trim(),
    supersedes_draft_id: supersedes_draft_id?.toLowerCase(),
  };
}

function notFound(): never {
  throw new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy số dư đầu kỳ');
}

function conflict(): never {
  throw new CanonicalApiException(
    409,
    'INVALID_STATE_TRANSITION',
    'Trạng thái số dư đầu kỳ không hợp lệ'
  );
}

function view(row: SettlementOpeningCarry) {
  return {
    id: row.id,
    carrier_account_id: row.carrier_account_id,
    first_cutoff: row.first_cutoff.toISOString(),
    opening_carry_vnd: Number(row.opening_carry_vnd),
    status: row.approved_by === null ? ('DRAFT' as const) : ('APPROVED' as const),
    created_by: row.created_by,
    created_at: row.created_at.toISOString(),
    approved_by: row.approved_by,
    approved_at: row.approved_at?.toISOString() ?? null,
  };
}

@Injectable()
export class SettlementOpeningCarryService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  private async write<T>(
    actor: ActorContext,
    permission: string,
    run: (tx: Prisma.TransactionClient, scope: ThresholdScope) => Promise<T>
  ): Promise<T> {
    try {
      return await this.db.$transaction(
        async (tx) => {
          const scope = await authorizeThresholdWriter(tx, this.rbac, actor, permission);
          return run(tx, scope);
        },
        { isolationLevel: 'RepeatableRead' }
      );
    } catch (error) {
      if (isTransactionConflict(error))
        throw new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', 'Hệ thống đang bận', true);
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        conflict();
      throw error;
    }
  }

  private async audit(
    tx: Prisma.TransactionClient,
    row: SettlementOpeningCarry,
    actorId: string,
    correlationId: string,
    action: 'drafted' | 'approved' | 'superseded'
  ): Promise<void> {
    await tx.auditLog.create({
      data: {
        merchant_id: row.merchant_id,
        user_id: actorId,
        actor: actorId,
        action: `settlement_opening_carry.${action}`,
        entity_type: 'settlement_opening_carry',
        entity_id: row.id,
        new_value: {
          carrier_account_id: row.carrier_account_id,
          first_cutoff: row.first_cutoff.toISOString(),
          status: view(row).status,
          correlation_id: auditCorrelation(correlationId),
        },
      },
    });
  }

  private async granted(tx: Prisma.TransactionClient, scope: ThresholdScope, id: string) {
    if (!isUuid(id)) return notFound();
    const row = await tx.settlementOpeningCarry.findFirst({
      where: {
        id: id.toLowerCase(),
        merchant_id: scope.merchantId,
        carrier_account: scope.accounts,
      },
    });
    return row ?? notFound();
  }

  detail(actor: ActorContext, id: string) {
    return this.db.$transaction(
      async (tx) => {
        const scope = await authorizeThresholdReader(tx, this.rbac, actor, APPROVE_PERMISSION);
        const row = await this.granted(tx, scope, id);
        return { ...view(row), source_reference: row.source_reference };
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }

  draft(actor: ActorContext, body: unknown, correlationId: string) {
    return this.write(actor, AUTHOR_PERMISSION, async (tx, scope) => {
      const { supersedes_draft_id, ...input } = draftInput(body);
      const account = await tx.carrierAccount.findFirst({
        where: { AND: [scope.accounts, { id: input.carrier_account_id }] },
        select: { id: true },
      });
      if (!account) return notFound();
      const key = { merchant_id: scope.merchantId, carrier_account_id: account.id };
      if (!(await lockCutoffAccount(tx, key))) return notFound();
      const policies = await loadApprovedSettlementPolicies(tx, scope.merchantId, [account.id]);
      if (!isScheduledCutoff(policies, account.id, input.first_cutoff)) invalid('first_cutoff');
      if (supersedes_draft_id) {
        const draft = await tx.settlementOpeningCarry.findFirst({
          where: { ...key, id: supersedes_draft_id, approved_by: null },
        });
        if (!draft) return conflict();
        // The ID identifies the evidence the checker read. Replacing the row retires that ID.
        await tx.settlementOpeningCarry.delete({
          where: { ...key, id: draft.id, approved_by: null },
        });
        await this.audit(tx, draft, scope.userId, correlationId, 'superseded');
      }
      const row = await tx.settlementOpeningCarry.create({
        data: { ...input, ...key, created_by: scope.userId },
      });
      await this.audit(tx, row, scope.userId, correlationId, 'drafted');
      return view(row);
    });
  }

  approve(actor: ActorContext, id: string, body: unknown, correlationId: string) {
    return this.write(actor, APPROVE_PERMISSION, async (tx, scope) => {
      const target = await this.granted(tx, scope, id);
      if (
        body !== undefined &&
        (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length > 0)
      )
        invalid('body', 'UNEXPECTED_BODY');
      const key = { merchant_id: scope.merchantId, carrier_account_id: target.carrier_account_id };
      if (!(await lockCutoffAccount(tx, key))) return notFound();
      if (target.approved_by !== null) return conflict();
      if (target.created_by === scope.userId)
        throw new CanonicalApiException(
          403,
          'SELF_REVIEW_FORBIDDEN',
          'Người tạo số dư không thể tự duyệt'
        );
      const policies = await loadApprovedSettlementPolicies(tx, scope.merchantId, [
        target.carrier_account_id,
      ]);
      if (!isScheduledCutoff(policies, target.carrier_account_id, target.first_cutoff))
        return conflict();
      const row = await tx.settlementOpeningCarry.update({
        where: { id: target.id, ...key },
        data: { approved_by: scope.userId, approved_at: new Date() },
      });
      await this.audit(tx, row, scope.userId, correlationId, 'approved');
      return view(row);
    });
  }
}

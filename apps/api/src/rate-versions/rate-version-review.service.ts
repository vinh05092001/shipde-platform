import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import type { RateVersion } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { isDeadlockOrSerializationError, RbacService } from '../rbac/rbac.service';
import { assertExamplesPass } from './rate-test-example-check';
import { assertServiceInCatalog } from './rate-version-catalog';
import { isUuid } from './rate-version-input';
import {
  AUTHOR_PERMISSION,
  UUID_ONLY,
  accountFilter,
  assertSessionActive,
  forbidden,
  notFound,
  toRateVersion,
  type RateActor,
} from './rate-versions.service';

/** D1: approving or rejecting a submitted rate version needs the approve grant. */
export const APPROVE_PERMISSION = 'reconciliation:approve_rate_policy';

type Status = RateVersion['status'];
type LockedRow = {
  id: string;
  status: string;
  carrier_account_id: string;
  service_code: string;
  created_by: string;
  submitted_by: string | null;
  source_reference: string;
};

const invalidState = (): never => {
  throw new CanonicalApiException(
    409,
    'INVALID_STATE_TRANSITION',
    'Trạng thái biểu giá không cho phép thao tác này'
  );
};
const selfReview = (): never => {
  throw new CanonicalApiException(
    403,
    'SELF_REVIEW_FORBIDDEN',
    'Người tạo hoặc người gửi duyệt không thể tự duyệt biểu giá'
  );
};
const conflict = () =>
  new CanonicalApiException(409, 'CONFLICT', 'Biểu giá đang được xử lý, hãy thử lại', true);

const same = (a: string | null, b: string) => a !== null && a.toLowerCase() === b.toLowerCase();

interface Transition {
  permission: string;
  from: Status;
  to: Status;
  action: 'rate_version.submitted' | 'rate_version.approved' | 'rate_version.rejected';
  /** D2: approve and reject are the checker's step; the maker can never take it. */
  checker: boolean;
  /** D9: approval also needs the service code in the carrier's live service catalog. */
  catalog?: boolean;
  /** FEAT-RATE-05 D12: approval re-runs every stored test example first. */
  examples?: boolean;
  data: (userId: string, now: Date) => Prisma.RateContractVersionUpdateManyMutationInput;
}

/** FEAT-RATE-03 A1: DRAFT -> PENDING_REVIEW -> APPROVED | REJECTED by a different reviewer. */
@Injectable()
export class RateVersionReviewService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  submit(actor: RateActor, id: string, correlationId: string) {
    return this.run(actor, id, correlationId, {
      permission: AUTHOR_PERMISSION,
      from: 'DRAFT',
      to: 'PENDING_REVIEW',
      action: 'rate_version.submitted',
      checker: false,
      data: (userId, now) => ({
        status: 'PENDING_REVIEW',
        submitted_by: userId,
        submitted_at: now,
      }),
    });
  }

  approve(actor: RateActor, id: string, correlationId: string) {
    return this.run(actor, id, correlationId, {
      permission: APPROVE_PERMISSION,
      from: 'PENDING_REVIEW',
      to: 'APPROVED',
      action: 'rate_version.approved',
      checker: true,
      catalog: true,
      examples: true,
      data: (userId, now) => ({ status: 'APPROVED', reviewed_by: userId, reviewed_at: now }),
    });
  }

  reject(actor: RateActor, id: string, reason: string, correlationId: string) {
    return this.run(actor, id, correlationId, {
      permission: APPROVE_PERMISSION,
      from: 'PENDING_REVIEW',
      to: 'REJECTED',
      action: 'rate_version.rejected',
      checker: true,
      data: (userId, now) => ({
        status: 'REJECTED',
        reviewed_by: userId,
        reviewed_at: now,
        review_note: reason,
      }),
    });
  }

  /**
   * D4: READ COMMITTED with the version row locked FOR UPDATE. A second transition on the same
   * version waits for the lock, then reads the committed status and gets 409; the conditional
   * update on the expected status is the backstop. A deadlock or serialization failure is 409
   * CONFLICT (retryable). Order (D5): grant, session, carrier account grant, state, maker-checker,
   * catalog (D9), then (approve only) every stored test example (FEAT-RATE-05 D12).
   */
  private async run(actor: RateActor, id: string, correlationId: string, step: Transition) {
    const { merchantId, userId } = actor;
    try {
      return await this.db.$transaction(
        async (tx) => {
          const { permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
          if (!permSet.has(step.permission)) forbidden();
          await assertSessionActive(tx, actor);
          const scope = await accountFilter(tx, actor);
          if (!isUuid(id)) notFound();
          const versionId = id.toLowerCase();
          const [row] = await tx.$queryRaw<LockedRow[]>`
            SELECT id, status, carrier_account_id, service_code, created_by, submitted_by,
              source_reference
            FROM rate_contract_versions
            WHERE id = ${versionId}::uuid AND merchant_id = ${merchantId}::uuid
            FOR UPDATE`;
          if (!row) return notFound();
          const allowed = scope.carrier_account_id?.in;
          if (allowed && !allowed.includes(row.carrier_account_id.toLowerCase())) notFound();
          if (row.status !== step.from) invalidState();
          // D3: a DRAFT written before FEAT-RATE-03 may hold a source reference that is blank
          // under trim() (the old CHECK was btrim only); it stays readable but never leaves DRAFT.
          if (step.to === 'PENDING_REVIEW' && row.source_reference.trim() === '') invalidState();
          if (step.checker && (same(row.created_by, userId) || same(row.submitted_by, userId)))
            selfReview();
          if (step.catalog) await assertServiceInCatalog(tx, merchantId, row);
          // FEAT-RATE-05 D12: the row lock freezes terms and examples; a failure writes nothing.
          let examplesChecked: number | undefined;
          if (step.examples) {
            const { test_examples, ...terms } = await tx.rateContractVersion.findFirstOrThrow({
              where: { id: row.id, merchant_id: merchantId },
              include: { rules: true, test_examples: true },
            });
            examplesChecked = assertExamplesPass(toRateVersion(terms), test_examples);
          }
          const updated = await tx.rateContractVersion.updateMany({
            where: { id: row.id, merchant_id: merchantId, status: step.from },
            data: step.data(userId, new Date()),
          });
          if (updated.count !== 1) invalidState();
          const next = await tx.rateContractVersion.findFirstOrThrow({
            where: { id: row.id, merchant_id: merchantId },
            include: { rules: true },
          });
          // D7: structured fields only; the reject reason and source text never enter the audit.
          const correlation = UUID_ONLY.test(correlationId) ? correlationId : undefined;
          const metadata = {
            ...(correlation && { correlation_id: correlation }),
            carrier_account_id: next.carrier_account_id,
            service_code: next.service_code,
            version: next.version,
            from_status: step.from,
            to_status: step.to,
            ...(step.to === 'REJECTED' && { reason_present: true }),
            ...(examplesChecked !== undefined && { examples_checked: examplesChecked }),
          };
          await tx.auditLog.create({
            data: {
              merchant_id: merchantId,
              user_id: userId,
              actor: userId,
              action: step.action,
              entity_type: 'rate_contract_version',
              entity_id: next.id,
              old_value: { status: step.from },
              new_value: redactSensitiveData(metadata) as Prisma.InputJsonObject,
              reason: correlation ? `correlation_id:${correlation}` : null,
            },
          });
          return toRateVersion(next);
        },
        { isolationLevel: 'ReadCommitted' }
      );
    } catch (err) {
      if (!(err instanceof CanonicalApiException) && isDeadlockOrSerializationError(err))
        throw conflict();
      throw err;
    }
  }
}

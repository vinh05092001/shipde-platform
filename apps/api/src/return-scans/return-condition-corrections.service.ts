import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import {
  correctionInput,
  type CorrectionInput,
  keyedCorrection,
  recordView,
  sameAnswers,
} from './return-condition-correction-input';
import {
  canonicalReceiptId,
  issuesOf,
  type KeyedCondition,
  quantityResult,
} from './return-condition-input';
import { CHECK_FIELDS, scannedReceipt } from './return-condition-receipt';
import { authorize, conflict } from './return-scan-access';

type Tx = Prisma.TransactionClient;
type Receipt = Awaited<ReturnType<typeof scannedReceipt>>;
const HISTORY_FIELDS = {
  revision: true,
  reason: true,
  previous_package_state: true,
  previous_seal_state: true,
  previous_item_state: true,
  previous_received_quantity: true,
  previous_damage_state: true,
  previous_outcome: true,
  corrected_at: true,
  corrected_by: true,
} as const;

function stale(check_id?: string): never {
  return conflict(
    'CONDITION_REVISION_STALE',
    'Phiếu kiểm tra đã được sửa bởi người khác, hãy tải lại trước khi sửa',
    'RELOAD_CHECKLIST',
    check_id ? { check_id } : undefined
  );
}

function notRecorded(): never {
  throw new CanonicalApiException(
    404,
    'CONDITION_NOT_RECORDED',
    'Phiếu nhận này chưa có kết quả kiểm tra tình trạng',
    false,
    'RECORD_CHECKLIST'
  );
}

const isRace = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/** FEAT-RET-03 A2: read a receipt's checklist with its history, and correct it as a second person. */
@Injectable()
export class ReturnConditionCorrectionsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** D9: the checklist of a receipt the caller can see; tenant-wide search may read. */
  async read(actor: ActorContext, rawReceiptId: string, cid: string) {
    const receiptId = canonicalReceiptId(rawReceiptId);
    const data = await inScopeSnapshot(this.db, async (tx: Tx) => {
      const scopes = await authorize(this.rbac, tx, actor);
      const found = await scannedReceipt(tx, actor.merchantId, scopes, receiptId, 'read');
      const check = await this.checkOf(tx, actor.merchantId, found.record.id);
      if (!check) notRecorded();
      return this.view(tx, actor.merchantId, check, found);
    });
    return { data, meta: { correlation_id: cid } };
  }

  /**
   * D10–D12: replaces the answers of the current revision, keeping the replaced ones as history. The
   * same key and body replay the current checklist; a lost race is retried once in a new snapshot.
   */
  async correct(
    actor: ActorContext,
    rawReceiptId: string,
    body: unknown,
    key: unknown,
    cid: string,
    nonInteger: string | null = null
  ) {
    const receiptId = canonicalReceiptId(rawReceiptId);
    const input = correctionInput(body, nonInteger);
    const keyed = keyedCorrection(key, receiptId, input);
    for (let attempt = 1; ; attempt++) {
      try {
        return {
          data: await this.apply(actor, receiptId, input, keyed, cid),
          meta: { correlation_id: cid },
        };
      } catch (error) {
        if (!isRace(error)) throw error;
        if (attempt >= 2) stale();
      }
    }
  }

  /** One RepeatableRead snapshot: permission, receipt, scope, key, checklist, rules, write, audit. */
  private apply(
    actor: ActorContext,
    receiptId: string,
    input: CorrectionInput,
    keyed: KeyedCondition,
    cid: string
  ) {
    const merchant_id = actor.merchantId;
    return inScopeSnapshot(this.db, async (tx: Tx) => {
      const scopes = await authorize(this.rbac, tx, actor);
      const found = await scannedReceipt(tx, merchant_id, scopes, receiptId, 'write');
      const prior = await tx.returnConditionCorrection.findFirst({
        where: { merchant_id, idempotency_key: keyed.idempotency_key },
        select: { check_id: true, request_hash: true },
      });
      const check = await this.checkOf(tx, merchant_id, found.record.id);
      if (prior && (prior.request_hash !== keyed.request_hash || prior.check_id !== check?.id))
        conflict(
          'IDEMPOTENCY_CONFLICT',
          'Khóa sửa phiếu đã được dùng cho một lần sửa khác',
          'USE_NEW_IDEMPOTENCY_KEY'
        );
      if (!check) notRecorded();
      if (prior) return this.view(tx, merchant_id, check, found);
      // D12 first: a correction of an older revision is stale whoever sends it.
      if (input.revision !== check.revision) stale(check.id);
      // D10: whoever last wrote the checklist cannot also be the one who corrects it.
      if ((check.corrected_by ?? check.checked_by) === actor.userId)
        throw new CanonicalApiException(
          403,
          'SECOND_PERSON_REQUIRED',
          'Người đã ghi phiếu kiểm tra không được tự sửa, cần một người khác',
          false,
          'ASK_ANOTHER_USER'
        );
      if (sameAnswers(check, input))
        throw new CanonicalApiException(
          400,
          'VALIDATION_ERROR',
          'Phiếu sửa không thay đổi câu trả lời nào',
          false,
          'FIX_FIELDS',
          [{ field: 'body', code: 'NO_CHANGE', message: 'Câu trả lời giống phiên bản hiện tại' }]
        );
      const outcome = issuesOf(
        input,
        quantityResult(input.received_quantity, check.expected_quantity)
      ).length
        ? 'ISSUE'
        : 'OK';
      const revision = check.revision + 1;
      const now = new Date();
      // The history row first: two corrections of one revision collide on (check_id, revision).
      await tx.returnConditionCorrection.create({
        data: {
          merchant_id,
          check_id: check.id,
          revision,
          reason: input.reason,
          previous_package_state: check.package_state,
          previous_seal_state: check.seal_state,
          previous_item_state: check.item_state,
          previous_received_quantity: check.received_quantity,
          previous_damage_state: check.damage_state,
          previous_outcome: check.outcome,
          corrected_at: now,
          corrected_by: actor.userId,
          ...keyed,
        },
      });
      const written = await tx.returnConditionCheck.updateMany({
        where: { id: check.id, merchant_id, revision: check.revision },
        data: {
          package_state: input.package,
          seal_state: input.seal,
          item_state: input.item,
          received_quantity: input.received_quantity,
          damage_state: input.damage,
          outcome,
          revision,
          corrected_at: now,
          corrected_by: actor.userId,
        },
      });
      if (written.count !== 1) stale(check.id);
      await tx.auditLog.create({
        data: {
          merchant_id,
          user_id: actor.userId,
          actor: actor.userId,
          action: 'RETURN_CONDITION_CORRECT',
          entity_type: 'ReturnConditionCheck',
          entity_id: check.id,
          // Ids and closed values only; a client correlation id only when it is a UUID (D13).
          old_value: { revision: check.revision, outcome: check.outcome },
          new_value: {
            return_record_id: found.record.id,
            revision,
            reason: input.reason,
            outcome,
            ...(isUuid(cid) && { correlation_id: cid }),
          },
        },
      });
      const current = await this.checkOf(tx, merchant_id, found.record.id);
      if (!current) throw new Error('corrected checklist missing');
      return this.view(tx, merchant_id, current, found);
    });
  }

  private checkOf(tx: Tx, merchant_id: string, return_record_id: string) {
    return tx.returnConditionCheck.findFirst({
      where: { merchant_id, return_record_id },
      select: CHECK_FIELDS,
    });
  }

  private async view(
    tx: Tx,
    merchant_id: string,
    check: NonNullable<Awaited<ReturnType<ReturnConditionCorrectionsService['checkOf']>>>,
    found: Receipt
  ) {
    const history = await tx.returnConditionCorrection.findMany({
      where: { merchant_id, check_id: check.id },
      orderBy: { revision: 'asc' },
      select: HISTORY_FIELDS,
    });
    return recordView(check, history, found.receipt);
  }
}

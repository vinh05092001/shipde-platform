import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, ShipmentCreateCommand } from '@prisma/client';
import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import {
  authorize,
  notFound,
  orderAccess,
  scopeForbidden,
} from '../shipment-drafts/shipment-draft-access';
import { WAYBILL } from './carrier-create-gateway';
import { conflict } from './shipment-create-audit';
import { settleCommand, type Result } from './shipment-create-outcome';
import { MAX_ATTEMPTS, commandView } from './shipment-create-policy';

type Tx = Prisma.TransactionClient;
const BODY_KEYS = new Set(['attempt', 'outcome', 'waybill_code']);
export type ManualSettleInput = {
  attempt: number;
  outcome: 'CREATED' | 'NOT_CREATED';
  waybill_code: string | null;
};

/** Parses POST /shipment-drafts/{id}/create/reconcile (FEAT-SHP-02 D12); every bad field is listed. */
export function manualSettleInput(raw: unknown): ManualSettleInput {
  const errors: CanonicalFieldError[] = [];
  const fail = (field: string, message: string, code = 'INVALID') =>
    errors.push({ field, code, message });
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  if (!body) fail('body', 'Phải là một đối tượng JSON');
  const read = (body ?? {}) as Record<string, unknown>;
  for (const key of Object.keys(read).filter((k) => !BODY_KEYS.has(k)))
    fail(key, 'Trường không được hỗ trợ', 'UNKNOWN_FIELD');
  const { attempt, outcome, waybill_code = null } = read;
  if (
    body &&
    !(Number.isInteger(attempt) && Number(attempt) >= 1 && Number(attempt) <= MAX_ATTEMPTS)
  )
    fail('attempt', `Phải là số nguyên từ 1 đến ${MAX_ATTEMPTS}`);
  if (body && outcome !== 'CREATED' && outcome !== 'NOT_CREATED')
    fail('outcome', 'Phải là CREATED hoặc NOT_CREATED');
  const waybillOk = typeof waybill_code === 'string' && WAYBILL.test(waybill_code);
  if (body && outcome === 'CREATED' && !waybillOk)
    fail('waybill_code', 'Nhập mã vận đơn hãng đã cấp (chữ, số, . _ -; tối đa 64 ký tự)');
  if (body && outcome === 'NOT_CREATED' && waybill_code !== null)
    fail('waybill_code', 'Không có mã vận đơn khi hãng chưa tạo đơn');
  if (errors.length)
    throw new CanonicalApiException(
      400,
      'VALIDATION_ERROR',
      'Thông tin đối soát chưa hợp lệ',
      false,
      'FIX_FIELDS',
      errors
    );
  return {
    attempt: attempt as number,
    outcome: outcome as ManualSettleInput['outcome'],
    waybill_code: outcome === 'CREATED' ? (waybill_code as string) : null,
  };
}

/** The outcome a person records: created with the carrier's waybill, or confirmed not created. */
export function manualResult(input: ManualSettleInput): Result {
  return input.outcome === 'CREATED'
    ? { status: 'CREATED', waybill_code: input.waybill_code, failure_code: null }
    : { status: 'CREATE_FAILED', waybill_code: null, failure_code: 'CONFIRMED_NOT_CREATED' };
}

/**
 * SETTLE when the command waits for a person at the attempt the screen showed; REPLAY when it
 * already holds exactly this outcome at that attempt (a repeated click). Otherwise 409: the command
 * does not wait for a person, or the screen showed an older attempt.
 */
export function manualDecision(
  command: ShipmentCreateCommand,
  input: ManualSettleInput
): 'SETTLE' | 'REPLAY' {
  const target = manualResult(input);
  const same =
    command.attempt === input.attempt &&
    command.status === target.status &&
    command.waybill_code === target.waybill_code &&
    command.failure_code === target.failure_code;
  if (same) return 'REPLAY';
  if (command.status !== 'CREATE_OUTCOME_UNKNOWN' || !command.manual_reconciliation)
    conflict(
      'RECONCILIATION_NOT_REQUIRED',
      'Lệnh tạo vận đơn không chờ đối soát thủ công',
      'RELOAD_DRAFT'
    );
  if (command.attempt !== input.attempt)
    conflict('VERSION_CONFLICT', 'Lệnh tạo vận đơn đã đổi lần gửi', 'RELOAD_DRAFT', {
      current_attempt: command.attempt,
    });
  return 'SETTLE';
}

/**
 * FEAT-SHP-02 D12: a person settles a create command that waits for manual reconciliation. Guards
 * match the create route (permission, then the draft under the order's write scope); the outcome is
 * written by the shared conditional settle, which also materialises a created shipment (D11).
 */
@Injectable()
export class ShipmentManualSettleService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async settle(actor: ActorContext, draftId: string, body: unknown, cid: string) {
    const input = manualSettleInput(body);
    const draft_id = isUuid(draftId) ? draftId.toLowerCase() : null;
    let command = await inScopeSnapshot(this.db, (tx) => this.command(tx, actor, draft_id));
    if (manualDecision(command, input) === 'SETTLE') {
      const by = { cid, user_id: actor.userId };
      command = await settleCommand(this.db, command, manualResult(input), by, { person: true });
      // Another writer moved it first: answer from the row as it is now.
      if (manualDecision(command, input) !== 'REPLAY')
        conflict('RECONCILIATION_NOT_REQUIRED', 'Lệnh tạo vận đơn vừa thay đổi', 'RELOAD_DRAFT');
    }
    return { data: commandView(command), meta: { correlation_id: cid } };
  }

  private async command(tx: Tx, actor: ActorContext, draft_id: string | null) {
    const merchant_id = actor.merchantId;
    const scopes = await authorize(this.rbac, tx, actor);
    const draft = draft_id
      ? await tx.shipmentDraft.findFirst({
          where: { id: draft_id, merchant_id },
          include: { order: { select: { branch_id: true, warehouse_id: true } } },
        })
      : null;
    const access = draft ? await orderAccess(tx, merchant_id, scopes, draft.order) : 'none';
    if (!draft || access === 'none') notFound();
    if (access !== 'write') scopeForbidden();
    const command = await tx.shipmentCreateCommand.findFirst({
      where: { merchant_id, draft_id: draft.id },
    });
    if (!command)
      conflict('RECONCILIATION_NOT_REQUIRED', 'Bản nháp chưa được gửi tạo vận đơn', 'OPEN_DRAFT');
    return command;
  }
}

import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { ExceptionRedelivery } from '@shipde/contracts';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { requestId, stepInput } from './checklist-input';
import { type ChecklistRefusal, closeDecision, tickDecision } from './checklist-rules';
import {
  type Authorized,
  authorizeRedelivery,
  conflict,
  notFound,
  versionExhausted,
  writableCase,
} from './redelivery-case';
import { MAX_VERSION, caseId, redeliveryInput } from './redelivery-input';
import { REATTEMPTING } from './redelivery-rules';
import { REQUEST_FIELDS, type RequestRow, view } from './redelivery-view';

type Tx = Prisma.TransactionClient;

const REFUSALS: Record<ChecklistRefusal['code'], string> = {
  CHECKLIST_NOT_APPLICABLE: 'Yêu cầu giao lại này không có danh sách việc thủ công',
  STEP_ALREADY_DONE: 'Bước này đã được ghi nhận với mã tiếp nhận khác',
  CHECKLIST_CLOSED: 'Danh sách việc giao lại đã đóng',
  VERSION_CONFLICT: 'Yêu cầu giao lại đã được người khác cập nhật',
  CHECKLIST_INCOMPLETE: 'Chưa hoàn thành mọi bước của danh sách việc',
  CASE_CLOSED: 'Ca ngoại lệ đã kết thúc',
};

function refuse(refused: ChecklistRefusal): never {
  const { code, ...extra } = refused;
  conflict(code, REFUSALS[code], extra);
}

/** FEAT-EXC-04 A2: manual checklist progress (D11) and close (D12) of one redelivery request. */
@Injectable()
export class ChecklistService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async tick(
    actor: ActorContext,
    rawCase: unknown,
    rawRequest: unknown,
    body: unknown,
    cid: string
  ) {
    const data = await inScopeSnapshot(this.db, async (tx) => {
      const auth = await authorizeRedelivery(tx, this.rbac, actor);
      const input = stepInput(body);
      const { kase, row } = await this.load(tx, auth, rawCase, rawRequest);
      const decision = tickDecision(row, input);
      if (decision === 'REPLAY') return view(row, kase, true);
      if (decision !== 'TICK') refuse(decision);
      const next: RequestRow = {
        ...row,
        checklist_done: [...row.checklist_done, input.step],
        carrier_reference: input.carrier_reference ?? row.carrier_reference,
        version: row.version + 1,
      };
      await this.save(tx, auth, row, {
        checklist_done: { set: next.checklist_done },
        carrier_reference: next.carrier_reference,
        version: next.version,
      });
      // The carrier reference is free text: the audit says only that one was recorded (D14).
      await this.audit(tx, auth, row.id, 'EXCEPTION_REDELIVERY_CHECKLIST_STEP', {
        old_value: { case_id: kase.id, version: row.version },
        new_value: {
          case_id: kase.id,
          step: input.step,
          version: next.version,
          ...(input.carrier_reference !== null && { carrier_reference_recorded: true }),
        },
      });
      return view(next, kase, false);
    });
    return this.answer(data, cid);
  }

  async close(
    actor: ActorContext,
    rawCase: unknown,
    rawRequest: unknown,
    body: unknown,
    cid: string
  ) {
    const data = await inScopeSnapshot(this.db, async (tx) => {
      const auth = await authorizeRedelivery(tx, this.rbac, actor);
      const input = redeliveryInput(body);
      const { kase, row } = await this.load(tx, auth, rawCase, rawRequest);
      const decision = closeDecision(row, input.version, kase.status);
      if (decision === 'REPLAY') return view(row, kase, true);
      if (decision !== 'CLOSE') refuse(decision);
      // The carrier was asked by phone: the case awaits the reattempt, as on the carrier path (D12).
      const moves = !REATTEMPTING.has(kase.status);
      if (moves && kase.version >= MAX_VERSION) versionExhausted();
      const closed_at = new Date();
      const next: RequestRow = {
        ...row,
        status: 'CHECKLIST_DONE',
        closed_at,
        version: row.version + 1,
      };
      await this.save(tx, auth, row, {
        status: next.status,
        closed_at,
        closed_by: auth.actorSnapshot.userId,
        version: next.version,
      });
      const after = moves
        ? { status: 'REATTEMPT_REQUESTED' as const, version: kase.version + 1 }
        : kase;
      if (moves) {
        const changed = await tx.exceptionCase.updateMany({
          where: { id: kase.id, merchant_id: auth.merchant_id, version: kase.version },
          data: { status: after.status, version: { increment: 1 } },
        });
        // Unreachable under RepeatableRead (a concurrent write aborts the snapshot), kept fail-closed.
        if (changed.count !== 1) refuse({ code: 'VERSION_CONFLICT', current_version: row.version });
      }
      await this.audit(tx, auth, row.id, 'EXCEPTION_REDELIVERY_CHECKLIST_CLOSE', {
        old_value: {
          case_id: kase.id,
          status: row.status,
          version: row.version,
          case_status: kase.status,
          case_version: kase.version,
        },
        new_value: {
          case_id: kase.id,
          status: next.status,
          version: next.version,
          case_status: after.status,
          case_version: after.version,
        },
      });
      return view(next, after, false);
    });
    return this.answer(data, cid);
  }

  private answer(data: ExceptionRedelivery, cid: string) {
    return { status: 200, body: { data, meta: { correlation_id: cid } } };
  }

  /** D13: the writable case (D3), then its request; another case's or shop's request is 404. */
  private async load(tx: Tx, auth: Authorized, rawCase: unknown, rawRequest: unknown) {
    const kase = await writableCase(tx, auth, caseId(rawCase));
    const id = requestId(rawRequest);
    if (!id) notFound();
    const row = await tx.exceptionRedeliveryRequest.findFirst({
      where: { id, merchant_id: auth.merchant_id, case_id: kase.id },
      select: REQUEST_FIELDS,
    });
    if (!row) notFound();
    return { kase, row };
  }

  /** Writes the request only at the version this snapshot read. */
  private async save(
    tx: Tx,
    auth: Authorized,
    row: RequestRow,
    data: Prisma.ExceptionRedeliveryRequestUpdateManyMutationInput
  ) {
    const changed = await tx.exceptionRedeliveryRequest.updateMany({
      where: { id: row.id, merchant_id: auth.merchant_id, version: row.version },
      data,
    });
    if (changed.count !== 1) refuse({ code: 'VERSION_CONFLICT', current_version: row.version });
  }

  private async audit(
    tx: Tx,
    auth: Authorized,
    entity_id: string,
    action: string,
    values: { old_value: Prisma.InputJsonObject; new_value: Prisma.InputJsonObject }
  ) {
    const user = auth.actorSnapshot.userId;
    await tx.auditLog.create({
      data: {
        merchant_id: auth.merchant_id,
        user_id: user,
        actor: user,
        action,
        entity_type: 'ExceptionRedeliveryRequest',
        entity_id,
        ...values,
      },
    });
  }
}
